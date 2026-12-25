import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { runAgentTurn } from "../src/agent.js";
import { resolveChatCompletionsUrl, normalizeAssistantMessage } from "../src/model.js";
import { readLoopState } from "../src/loop-state.js";
import { makeConfig, makeLoopPaths, makeTempDir } from "./helpers.js";

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

async function startFakeModel(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
    }
    const parsed = raw ? JSON.parse(raw) : null;
    requests.push({ headers: req.headers, body: parsed, url: req.url });
    await handler({ index: requests.length, request: parsed, res });
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve(undefined));
        server.closeAllConnections?.();
      }),
  };
}

test("model helpers resolve URLs and normalize tool calls", () => {
  assert.equal(resolveChatCompletionsUrl("http://127.0.0.1:8080/v1"), "http://127.0.0.1:8080/v1/chat/completions");
  assert.equal(resolveChatCompletionsUrl("http://127.0.0.1:8080"), "http://127.0.0.1:8080/v1/chat/completions");
  assert.equal(resolveChatCompletionsUrl("http://host/v1/chat/completions"), "http://host/v1/chat/completions");
  assert.throws(() => resolveChatCompletionsUrl("  "), /baseUrl is not set/);

  const normalized = normalizeAssistantMessage({
    content: [{ type: "text", text: "hello " }, { type: "text", text: "world" }],
    tool_calls: [{ id: "call_9", function: { name: "shell", arguments: "{\"command\":\"ls\"}" } }],
  });
  assert.equal(normalized.content, "hello world");
  assert.equal(normalized.tool_calls.length, 1);
  assert.equal(normalized.tool_calls[0].id, "call_9");
  assert.equal(normalized.tool_calls[0].function.name, "shell");
  assert.throws(() => normalizeAssistantMessage(null), /no message/);
});

test("agent turn calls the model, runs tools, saves transcript and keeps the session", async () => {
  const tmp = await makeTempDir();
  const model = await startFakeModel(({ request, res }) => {
    const messages = request.messages;
    const last = messages[messages.length - 1];
    if (last.role === "tool") {
      sendJson(res, 200, { choices: [{ message: { role: "assistant", content: "Done. DAY DONE" } }] });
      return;
    }
    const finished = messages.some(
      (message) => message.role === "assistant" && typeof message.content === "string" && message.content.includes("Done. DAY DONE"),
    );
    if (finished) {
      sendJson(res, 200, { choices: [{ message: { role: "assistant", content: "Second turn done." } }] });
      return;
    }
    sendJson(res, 200, {
      choices: [
        {
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: {
                  name: "write_file",
                  arguments: JSON.stringify({ path: "hello.txt", content: "hi from agent" }),
                },
              },
              {
                id: "call_2",
                type: "function",
                function: {
                  name: "memory_note",
                  arguments: JSON.stringify({ note: "wrote hello.txt", kind: "progress" }),
                },
              },
            ],
          },
        },
      ],
    });
  });
  try {
    const { config } = makeConfig(tmp, {
      model: { baseUrl: model.url, apiKey: "secret-key", model: "test-model", timeoutMs: 5000 },
      agent: { maxToolSteps: 6, turnTimeoutSeconds: 5, temperature: 0.1, maxTokens: 512 },
      loop: { workspaceDir: path.join(tmp, "workspace"), idleMs: 10, waitForWake: false },
    });
    const paths = makeLoopPaths(tmp, config);
    await fs.mkdir(config.loop.workspaceDir, { recursive: true });
    const sessionId = "nightclaw-loop-2026-12-25";
    const result = await runAgentTurn({
      config,
      paths,
      sessionId,
      message: "YOUR MISSION: write hello.txt",
      now: () => new Date(2026, 11, 25, 10, 0, 0).getTime(),
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.output, "Done. DAY DONE");

    assert.equal(model.requests.length, 2);
    assert.equal(model.requests[0].url, "/v1/chat/completions");
    assert.equal(model.requests[0].headers.authorization, "Bearer secret-key");
    assert.equal(model.requests[0].body.model, "test-model");
    assert.equal(model.requests[0].body.temperature, 0.1);
    assert.equal(model.requests[0].body.max_tokens, 512);
    assert.equal(model.requests[0].body.tools.length, 7);
    assert.equal(model.requests[0].body.messages[0].role, "system");
    assert.match(model.requests[0].body.messages[0].content, /You are NightClaw/);
    assert.equal(model.requests[0].body.messages[1].role, "user");
    assert.match(model.requests[0].body.messages[1].content, /YOUR MISSION: write hello.txt/);

    const toolMessages = model.requests[1].body.messages.filter((message) => message.role === "tool");
    assert.equal(toolMessages.length, 2);
    assert.equal(toolMessages[0].tool_call_id, "call_1");
    assert.equal(JSON.parse(toolMessages[0].content).ok, true);
    assert.equal(JSON.parse(toolMessages[1].content).ok, true);

    assert.equal(
      await fs.readFile(path.join(config.loop.workspaceDir, "hello.txt"), "utf8"),
      "hi from agent",
    );
    const daily = await fs.readFile(path.join(paths.memoryDir, "2026-12-25.md"), "utf8");
    assert.match(daily, /wrote hello\.txt/);
    assert.match(await fs.readFile(paths.progressFile, "utf8"), /wrote hello\.txt/);
    const transcriptFile = path.join(paths.sessionsDir, `${sessionId}.json`);
    const transcript = JSON.parse(await fs.readFile(transcriptFile, "utf8"));
    assert.equal(transcript.sessionId, sessionId);
    assert.ok(transcript.messages.some((message) => message.role === "tool"));
    assert.ok(transcript.messages.some((message) => message.role === "assistant" && message.content === "Done. DAY DONE"));

    const second = await runAgentTurn({
      config,
      paths,
      sessionId,
      message: "NightClaw loop progress: turn 2",
      now: () => new Date(2026, 11, 25, 10, 5, 0).getTime(),
    });
    assert.equal(second.output, "Second turn done.");
    assert.equal(model.requests.length, 3);
    const sent = model.requests[2].body.messages;
    assert.ok(sent.some((message) => message.role === "assistant" && message.content === "Done. DAY DONE"));
    assert.ok(sent.some((message) => message.role === "tool" && message.tool_call_id === "call_1"));
    assert.equal(sent[sent.length - 1].role, "user");
    assert.match(sent[sent.length - 1].content, /turn 2/);
  } finally {
    await model.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("agent reports HTTP errors, tool step limits and timeouts", async () => {
  const tmp = await makeTempDir();
  let mode = "error";
  const model = await startFakeModel(({ request, res }) => {
    if (mode === "error") {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("model exploded");
      return;
    }
    if (mode === "loop") {
      sendJson(res, 200, {
        choices: [
          {
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                { id: "call_x", type: "function", function: { name: "memory_note", arguments: "not-json" } },
              ],
            },
          },
        ],
      });
      return;
    }
    if (mode === "unknown") {
      sendJson(res, 200, {
        choices: [
          {
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                { id: "call_u", type: "function", function: { name: "not_a_tool", arguments: "{}" } },
              ],
            },
          },
        ],
      });
      return;
    }
    // Slow mode: keep the request open until the client aborts.
    res.on("close", () => undefined);
    void request;
  });
  try {
    const { config } = makeConfig(tmp, {
      model: { baseUrl: model.url, apiKey: "", model: "test-model", timeoutMs: 1000 },
      agent: { maxToolSteps: 1, turnTimeoutSeconds: 1 },
      loop: { workspaceDir: path.join(tmp, "workspace"), idleMs: 10, waitForWake: false },
    });
    const paths = makeLoopPaths(tmp, config);
    await fs.mkdir(config.loop.workspaceDir, { recursive: true });

    const httpError = await runAgentTurn({
      config,
      paths,
      sessionId: "session-error",
      message: "do work",
      timeoutMs: 5000,
    });
    assert.equal(httpError.output, "");
    assert.equal(httpError.exitCode, null);
    assert.match(httpError.error, /HTTP 500/);
    assert.match(httpError.error, /model exploded/);

    mode = "loop";
    const stepLimit = await runAgentTurn({
      config,
      paths,
      sessionId: "session-loop",
      message: "do work",
      timeoutMs: 5000,
    });
    assert.match(stepLimit.error ?? "", /more than 1 tool steps/);
    assert.equal(stepLimit.timedOut, false);

    mode = "unknown";
    const unknownTool = await runAgentTurn({
      config,
      paths,
      sessionId: "session-unknown",
      message: "do work",
      timeoutMs: 5000,
    });
    assert.match(unknownTool.error ?? "", /more than 1 tool steps/);
    const unknownTranscript = JSON.parse(
      await fs.readFile(path.join(paths.sessionsDir, "session-unknown.json"), "utf8"),
    );
    const toolMessage = unknownTranscript.messages.find((message) => message.role === "tool");
    assert.match(toolMessage?.content ?? "", /Unknown tool: not_a_tool/);

    mode = "slow";
    const timedOut = await runAgentTurn({
      config,
      paths,
      sessionId: "session-slow",
      message: "wait forever",
      timeoutMs: 1000,
    });
    assert.equal(timedOut.timedOut, true);
    assert.match(timedOut.error, /timed out/);
    assert.equal(timedOut.output, "");
    const state = await readLoopState(paths.stateFile);
    assert.equal(state, null);
  } finally {
    await model.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
