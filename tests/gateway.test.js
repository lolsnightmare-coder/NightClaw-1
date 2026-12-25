import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { startControlUiServer } from "../src/gateway.js";
import { createFreshState, writeLoopState } from "../src/loop-state.js";
import { makeConfig, makeLoopPaths, makeTempDir } from "./helpers.js";

function fakeSpawn() {
  /** @type {{ spawn: any[], kill: any[] }} */
  const calls = { spawn: [], kill: [] };
  /** @type {Record<string, any>} */
  const handlers = {};
  const child = {
    pid: 4321,
    kill(signal) {
      calls.kill.push(signal);
    },
    on(event, callback) {
      handlers[event] = callback;
    },
  };
  const spawnLoop = (command, args, options) => {
    calls.spawn.push({ command, args, options });
    return child;
  };
  return { spawnLoop, calls, handlers };
}

test("Control UI serves dark mode by default with the NightClaw logo and status APIs", async () => {
  const tmp = await makeTempDir();
  const fake = fakeSpawn();
  const started = await (async () => {
    const { config } = makeConfig(tmp, {
      model: { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "super-secret", model: "qwen" },
      gateway: { host: "127.0.0.1", port: 18789, requireAuthForLocal: false },
      loop: { workspaceDir: path.join(tmp, "workspace"), idleMs: 10, waitForWake: false },
    });
    const paths = makeLoopPaths(tmp, config);
    const state = /** @type {any} */ (createFreshState("2026-12-25", "nightclaw-loop"));
    state.sessionId = "nightclaw-loop-2026-12-25";
    state.turnsToday = 3;
    state.turnsTotal = 9;
    state.workMsToday = 2 * 3_600_000;
    state.workMsTotal = 20 * 3_600_000;
    state.lastOutput = "Finished the green timer.";
    state.lastTurnAt = new Date(2026, 11, 25, 10, 0, 0).getTime();
    await writeLoopState(paths.stateFile, state);
    await fs.mkdir(paths.memoryDir, { recursive: true });
    await fs.writeFile(paths.memoryFile, "# NightClaw memory note\n- rest note\n", "utf8");
    await fs.writeFile(paths.progressFile, "- progress entry\n", "utf8");
    await fs.writeFile(path.join(paths.memoryDir, "2026-12-25.md"), "- daily entry\n", "utf8");
    await fs.writeFile(paths.logFile, "2026-12-25T10:00:00.000Z turn=1 output=\"ok\"\n", "utf8");
    const server = await startControlUiServer({
      config,
      paths,
      env: { PATH: process.env.PATH ?? "" },
      port: 0,
      now: () => new Date(2026, 11, 25, 11, 0, 0).getTime(),
      spawnLoop: fake.spawnLoop,
      configPath: path.join(tmp, ".nightclaw", "nightclaw.json"),
    });
    return { server, config, paths };
  })();

  try {
    const { server, paths } = started;
    const base = server.url;

    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /<html lang="en" data-theme="dark">/);
    assert.match(html, /NightClaw/);
    assert.match(html, /<svg[\s>]/);
    assert.match(html, /Control UI/);
    assert.match(html, /color-scheme: dark/);
    assert.doesNotMatch(html, /openclaw/i);

    const logoRes = await fetch(`${base}/nightclaw-logo.svg`);
    assert.equal(logoRes.status, 200);
    assert.match(logoRes.headers.get("content-type") ?? "", /image\/svg\+xml/);
    assert.match(await logoRes.text(), /<svg/);

    const appRes = await fetch(`${base}/app.js`);
    assert.equal(appRes.status, 200);
    const appJs = await appRes.text();
    assert.match(appJs, /DEFAULT_THEME = "dark"/);
    assert.match(appJs, /\/api\/status/);
    assert.doesNotMatch(appJs, /openclaw/i);

    const health = await (await fetch(`${base}/healthz`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.app, "NightClaw");

    const statusRes = await fetch(`${base}/api/status`);
    assert.equal(statusRes.status, 200);
    const statusText = await statusRes.text();
    assert.doesNotMatch(statusText, /super-secret/);
    assert.doesNotMatch(statusText, /"apiKey"/);
    const status = JSON.parse(statusText);
    assert.equal(status.app, "NightClaw");
    assert.equal(status.dayKey, "2026-12-25");
    assert.equal(status.sessionId, "nightclaw-loop-2026-12-25");
    assert.equal(status.state.turnsToday, 3);
    assert.equal(status.state.turnsTotal, 9);
    assert.equal(status.hoursToday, 2);
    assert.equal(status.hoursTotal, 20);
    assert.equal(status.quota.dailyHoursMax, 13);
    assert.equal(status.quota.totalHoursGoal, 184);
    assert.equal(status.quota.remainingTotalHours, 164);
    assert.equal(status.loopProcess.running, false);
    assert.equal(status.model.model, "qwen");
    assert.equal(status.model.apiKey, undefined);
    assert.equal(status.paths.stateFile, paths.stateFile);

    const notes = await (await fetch(`${base}/api/notes`)).json();
    assert.match(notes.files.memoryNote.content, /rest note/);
    assert.match(notes.files.progress.content, /progress entry/);
    assert.match(notes.files.daily.content, /daily entry/);
    assert.match(notes.files.log.content, /turn=1/);

    const missingRes = await fetch(`${base}/nope`);
    assert.equal(missingRes.status, 404);
    assert.deepEqual(await missingRes.json(), { error: "not found" });

    const startRes = await fetch(`${base}/api/loop/start`, { method: "POST" });
    assert.equal(startRes.status, 200);
    const startedLoop = await startRes.json();
    assert.equal(startedLoop.started, true);
    assert.equal(startedLoop.running, true);
    assert.equal(fake.calls.spawn.length, 1);
    assert.match(fake.calls.spawn[0].args[0], /nightclaw\.mjs$/u);
    assert.deepEqual(fake.calls.spawn[0].args.slice(1), ["loop", "run"]);
    assert.equal(fake.calls.spawn[0].options.env.NIGHTCLAW_LOOP_STATE_DIR, paths.stateDir);

    const already = await (await fetch(`${base}/api/loop/start`, { method: "POST" })).json();
    assert.equal(already.started, false);

    const runningStatus = await (await fetch(`${base}/api/status`)).json();
    assert.equal(runningStatus.loopProcess.running, true);
    assert.equal(runningStatus.loopProcess.pid, 4321);

    const stopRes = await fetch(`${base}/api/loop/stop`, { method: "POST" });
    const stopped = await stopRes.json();
    assert.equal(stopped.stopped, true);
    assert.deepEqual(fake.calls.kill, ["SIGTERM"]);
    fake.handlers.exit?.();
    const idleStatus = await (await fetch(`${base}/api/status`)).json();
    assert.equal(idleStatus.loopProcess.running, false);

    const wrongMethod = await fetch(`${base}/api/loop/start`, { method: "GET" });
    assert.equal(wrongMethod.status, 405);
    const wrongMethodPost = await fetch(`${base}/api/status`, { method: "POST" });
    assert.equal(wrongMethodPost.status, 404);
  } finally {
    await started.server.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("Control UI screen endpoint returns 503 without a display tool", async () => {
  const tmp = await makeTempDir();
  const fake = fakeSpawn();
  const started = await (async () => {
    const { config } = makeConfig(tmp, {
      model: { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "secret", model: "qwen" },
      gateway: { host: "127.0.0.1", port: 18789, approveAll: true, requireAuthForLocal: false },
      loop: { workspaceDir: path.join(tmp, "workspace"), idleMs: 10, waitForWake: false },
    });
    const paths = makeLoopPaths(tmp, config);
    const server = await startControlUiServer({
      config,
      paths,
      env: { PATH: "" },
      port: 0,
      now: () => new Date(2026, 11, 25, 11, 0, 0).getTime(),
      spawnLoop: fake.spawnLoop,
      configPath: path.join(tmp, ".nightclaw", "nightclaw.json"),
    });
    return { server, config, paths };
  })();
  try {
    const { server } = started;
    const base = server.url;
    const res = await fetch(`${base}/api/screen`);
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.ok(body.error);
    const clickRes = await fetch(`${base}/api/screen/click`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ x: 1, y: 2 }),
    });
    assert.equal(clickRes.status, 500);
  } finally {
    await started.server.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("Control UI screen endpoint captures and drives the display with fake tools", async () => {
  const tmp = await makeTempDir();
  const fake = fakeSpawn();
  const binDir = path.join(tmp, "bin");
  const logFile = path.join(tmp, "fake.log");
  await fs.mkdir(binDir, { recursive: true });
  const script = [
    "#!/bin/sh",
    'name="${0##*/}"',
    `printf '%s %s\\n' "$name" "$*" >> "${logFile}"`,
    'for last in "$@"; do :; done',
    'if [ "$name" = "scrot" ]; then printf "fake-png" > "$last"; fi',
    "exit 0",
  ].join("\n");
  for (const name of ["xdotool", "scrot"]) {
    const file = path.join(binDir, name);
    await fs.writeFile(file, script, "utf8");
    await fs.chmod(file, 0o755);
  }
  const started = await (async () => {
    const { config } = makeConfig(tmp, {
      model: { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "secret", model: "qwen" },
      gateway: { host: "127.0.0.1", port: 18789, approveAll: true, requireAuthForLocal: false },
      loop: { workspaceDir: path.join(tmp, "workspace"), idleMs: 10, waitForWake: false },
    });
    const paths = makeLoopPaths(tmp, config);
    const server = await startControlUiServer({
      config,
      paths,
      env: { PATH: binDir },
      port: 0,
      now: () => new Date(2026, 11, 25, 11, 0, 0).getTime(),
      spawnLoop: fake.spawnLoop,
      configPath: path.join(tmp, ".nightclaw", "nightclaw.json"),
    });
    return { server, config, paths };
  })();
  try {
    const { server } = started;
    const base = server.url;
    const res = await fetch(`${base}/api/screen`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /image\/png/);
    assert.equal(await res.text(), "fake-png");

    const clickRes = await fetch(`${base}/api/screen/click`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ x: 10, y: 20 }),
    });
    assert.equal(clickRes.status, 200);
    assert.equal((await clickRes.json()).ok, true);

    const typeRes = await fetch(`${base}/api/screen/type`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    assert.equal(typeRes.status, 200);
    assert.equal((await typeRes.json()).ok, true);
  } finally {
    await started.server.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("Control UI chat endpoint returns transcript and queues input", async () => {
  const tmp = await makeTempDir();
  const fake = fakeSpawn();
  const started = await (async () => {
    const { config } = makeConfig(tmp, {
      model: { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "super-secret", model: "qwen" },
      gateway: { host: "127.0.0.1", port: 18789, requireAuthForLocal: false },
      loop: { workspaceDir: path.join(tmp, "workspace"), idleMs: 10, waitForWake: false },
    });
    const paths = makeLoopPaths(tmp, config);
    const state = /** @type {any} */ (createFreshState("2026-12-25", "nightclaw-loop"));
    state.sessionId = "nightclaw-loop-2026-12-25";
    await writeLoopState(paths.stateFile, state);
    await fs.mkdir(paths.sessionsDir, { recursive: true });
    await fs.writeFile(
      path.join(paths.sessionsDir, "nightclaw-loop-2026-12-25.json"),
      JSON.stringify({
        sessionId: state.sessionId,
        updatedAt: new Date(2026, 11, 25, 10, 0, 0).getTime(),
        messages: [
          { role: "system", content: "system prompt" },
          { role: "user", content: "do the work", createdAt: new Date(2026, 11, 25, 10, 0, 0).getTime() },
          {
            role: "assistant",
            content: "",
            tool_calls: [{ id: "c1", function: { name: "shell", arguments: JSON.stringify({ command: "ls" }) } }],
            createdAt: new Date(2026, 11, 25, 10, 0, 1).getTime(),
          },
          { role: "tool", name: "shell", tool_call_id: "c1", content: JSON.stringify({ ok: true, stdout: "a.txt" }), createdAt: new Date(2026, 11, 25, 10, 0, 2).getTime() },
          { role: "assistant", content: "Done. DAY DONE", createdAt: new Date(2026, 11, 25, 10, 0, 3).getTime() },
        ],
      }),
      "utf8",
    );
    const server = await startControlUiServer({
      config,
      paths,
      env: { PATH: process.env.PATH ?? "" },
      port: 0,
      now: () => new Date(2026, 11, 25, 11, 0, 0).getTime(),
      spawnLoop: fake.spawnLoop,
      configPath: path.join(tmp, ".nightclaw", "nightclaw.json"),
    });
    return { server, config, paths };
  })();

  try {
    const { server, paths } = started;
    const base = server.url;

    const chatRes = await fetch(`${base}/api/chat`);
    assert.equal(chatRes.status, 200);
    const chat = await chatRes.json();
    assert.equal(chat.sessionId, "nightclaw-loop-2026-12-25");
    assert.equal(chat.messages.length, 4);
    assert.equal(chat.messages[0].role, "user");
    assert.equal(chat.messages[1].role, "assistant");
    assert.equal(chat.messages[1].toolCalls[0].name, "shell");
    assert.equal(chat.messages[2].role, "tool");
    assert.equal(chat.messages[3].role, "assistant");
    assert.equal(chat.messages[3].text, "Done. DAY DONE");

    const limitRes = await fetch(`${base}/api/chat?limit=2`);
    const limited = await limitRes.json();
    assert.equal(limited.messages.length, 2);

    const transcriptAlias = await fetch(`${base}/api/transcript`);
    assert.equal(transcriptAlias.status, 200);

    const sendRes = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ text: "hello from ui" }),
    });
    assert.equal(sendRes.status, 200);
    const sent = await sendRes.json();
    assert.equal(sent.ok, true);
    assert.equal(sent.queued, true);

    const queued = JSON.parse(await fs.readFile(paths.chatInputFile, "utf8"));
    assert.equal(queued.length, 1);
    assert.equal(queued[0].text, "hello from ui");

    const emptySend = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(emptySend.status, 400);
  } finally {
    await started.server.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
