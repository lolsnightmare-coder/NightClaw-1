import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { makeTempDir } from "./helpers.js";

const execFileAsync = promisify(execFile);
const CLI = fileURLToPath(new URL("../nightclaw.mjs", import.meta.url));
const PKG = JSON.parse(await fs.readFile(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));

function cleanEnv(home) {
  const env = { ...process.env, HOME: home };
  for (const key of Object.keys(env)) {
    if (key.startsWith("NIGHTCLAW_")) {
      delete env[key];
    }
  }
  return env;
}

async function runCli(args, env, cwd) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI, ...args], {
      env,
      cwd,
      timeout: 30_000,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = /** @type {any} */ (error);
    return {
      code: typeof failure.code === "number" ? failure.code : 1,
      stdout: String(failure.stdout ?? ""),
      stderr: String(failure.stderr ?? ""),
    };
  }
}

test("CLI prints version and help without touching config", async () => {
  const home = await makeTempDir();
  try {
    const env = cleanEnv(home);
    const version = await runCli(["--version"], env, home);
    assert.equal(version.code, 0);
    assert.equal(version.stdout.trim(), `NightClaw ${PKG.version}`);

    const help = await runCli(["--help"], env, home);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /loop run/);
    assert.match(help.stdout, /gateway/);
    assert.match(help.stdout, /dark mode default/);
    assert.match(help.stdout, /tools list/);

    const tools = await runCli(["tools", "list"], env, home);
    assert.equal(tools.code, 0);
    for (const name of ["screen_screenshot", "mouse", "keyboard", "read_file", "write_file", "shell", "memory_note"]) {
      assert.match(tools.stdout, new RegExp(`^${name}:`, "m"));
    }

    const unknown = await runCli(["no-such-command"], env, home);
    assert.equal(unknown.code, 2);
    assert.match(unknown.stderr, /Unknown command/);

    const missingMission = await runCli(["loop", "run", "--mission-file", path.join(home, "missing.md")], env, home);
    assert.equal(missingMission.code, 1);
    assert.match(missingMission.stderr, /Cannot read mission file/);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("CLI config path, status and loop reset keep memory files safe", async () => {
  const home = await makeTempDir();
  try {
    const env = cleanEnv(home);
    const configPath = await runCli(["config", "path"], env, home);
    assert.equal(configPath.stdout.trim(), path.join(home, ".nightclaw", "nightclaw.json"));

    const stateDir = path.join(home, "state");
    await fs.mkdir(stateDir, { recursive: true });
    const stateFile = path.join(stateDir, "state.json");
    const memoryFile = path.join(stateDir, "memory-note.md");
    const progressFile = path.join(stateDir, "progress.md");
    await fs.writeFile(stateFile, JSON.stringify({ version: 1, dayKey: "2026-12-25", sessionId: "s" }), "utf8");
    await fs.writeFile(memoryFile, "keep this memory\n", "utf8");
    await fs.writeFile(progressFile, "keep this progress\n", "utf8");

    const reset = await runCli(["loop", "reset", "--state-dir", stateDir], env, home);
    assert.equal(reset.code, 0);
    assert.match(reset.stdout, /Removed /);
    await assert.rejects(() => fs.access(stateFile));
    assert.equal(await fs.readFile(memoryFile, "utf8"), "keep this memory\n");
    assert.equal(await fs.readFile(progressFile, "utf8"), "keep this progress\n");

    const status = await runCli(["loop", "status", "--state-dir", stateDir, "--json"], env, home);
    assert.equal(status.code, 0);
    const payload = JSON.parse(status.stdout);
    assert.equal(payload.state, null);
    assert.equal(payload.stateFile, stateFile);
    assert.equal(payload.memoryFile, memoryFile);
    assert.equal(payload.quota.dailyHoursMax, 13);
    assert.equal(payload.quota.totalHoursGoal, 184);

    const overall = await runCli(["status", "--json"], env, home);
    assert.equal(overall.code, 0);
    const overallPayload = JSON.parse(overall.stdout);
    assert.equal(overallPayload.app, "NightClaw");
    assert.equal(overallPayload.version, PKG.version);
    assert.equal(overallPayload.configPath, path.join(home, ".nightclaw", "nightclaw.json"));
    assert.equal(overallPayload.migration.migrated, false);
    assert.equal(overallPayload.configExists, false);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("CLI first run copies legacy config and memory into ~/.nightclaw", async () => {
  const home = await makeTempDir();
  try {
    const legacy = path.join(home, ".openclaw");
    await fs.mkdir(path.join(legacy, "nightclaw-loop"), { recursive: true });
    await fs.writeFile(path.join(legacy, "openclaw.json"), JSON.stringify({ gateway: { port: 19555 } }), "utf8");
    await fs.writeFile(path.join(legacy, "nightclaw-loop", "memory-note.md"), "legacy memory\n", "utf8");
    const env = cleanEnv(home);
    const result = await runCli(["status", "--json"], env, home);
    assert.equal(result.code, 0);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.migration.migrated, true);
    assert.equal(payload.configExists, true);
    const newConfig = JSON.parse(await fs.readFile(path.join(home, ".nightclaw", "nightclaw.json"), "utf8"));
    assert.equal(newConfig.gateway.port, 19555);
    assert.equal(
      await fs.readFile(path.join(home, ".nightclaw", "nightclaw-loop", "memory-note.md"), "utf8"),
      "legacy memory\n",
    );
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("loop run works end to end with a model server and the file tools", async () => {
  const home = await makeTempDir();
  const requests = [];
  const modelServer = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
    }
    const body = raw ? JSON.parse(raw) : null;
    requests.push(body);
    const messages = body?.messages ?? [];
    const last = messages[messages.length - 1];
    let response;
    if (last?.role === "tool") {
      response = { choices: [{ message: { role: "assistant", content: "Wrote e2e.txt. TASK COMPLETE" } }] };
    } else {
      response = {
        choices: [
          {
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  id: "call_e2e",
                  type: "function",
                  function: {
                    name: "write_file",
                    arguments: JSON.stringify({ path: "e2e.txt", content: "nightclaw works on its own code" }),
                  },
                },
              ],
            },
          },
        ],
      };
    }
    const payload = JSON.stringify(response);
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
    res.end(payload);
  });
  await new Promise((resolve) => {
    modelServer.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const address = modelServer.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const workspace = path.join(home, "workspace");
    const stateDir = path.join(home, "state");
    const configDir = path.join(home, ".nightclaw");
    await fs.mkdir(workspace, { recursive: true });
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(
      path.join(configDir, "nightclaw.json"),
      JSON.stringify({
        model: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "e2e-key", model: "e2e-model" },
        loop: { workspaceDir: workspace, waitForWake: false, idleMs: 10 },
      }),
      "utf8",
    );
    const missionFile = path.join(workspace, "AGENTS.md");
    await fs.writeFile(
      missionFile,
      "# NightClaw\n\n## YOUR MISSION\n- Write e2e.txt and stop.\n\n## Other\n- Ignore this.\n",
      "utf8",
    );
    const env = cleanEnv(home);
    const result = await runCli(
      [
        "loop",
        "run",
        "--mission-file",
        missionFile,
        "--state-dir",
        stateDir,
        "--once",
        "--exit-on-stop",
        "--turn-timeout",
        "10",
        "--json",
      ],
      env,
      home,
    );
    assert.equal(result.code, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.stopped, true);
    assert.equal(payload.reason, "TASK COMPLETE");
    assert.equal(payload.turnsRun, 1);
    assert.equal(payload.sessionId, `nightclaw-loop-${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-${String(new Date().getDate()).padStart(2, "0")}`);
    assert.equal(
      await fs.readFile(path.join(workspace, "e2e.txt"), "utf8"),
      "nightclaw works on its own code",
    );
    assert.equal(requests.length, 2);
    assert.equal(requests[0].model, "e2e-model");
    assert.equal(requests[0].messages[0].role, "system");
    assert.match(requests[0].messages[1].content, /Write e2e\.txt and stop/);
    assert.doesNotMatch(requests[0].messages[1].content, /Ignore this/);
    const memoryNote = await fs.readFile(path.join(stateDir, "memory-note.md"), "utf8");
    assert.match(memoryNote, /Reason: TASK COMPLETE/);
    const state = JSON.parse(await fs.readFile(path.join(stateDir, "state.json"), "utf8"));
    assert.equal(state.turnsToday, 1);
    assert.equal(state.stopReason, "TASK COMPLETE");
    const transcriptFile = path.join(stateDir, "sessions", `${payload.sessionId}.json`);
    const transcript = JSON.parse(await fs.readFile(transcriptFile, "utf8"));
    assert.ok(transcript.messages.some((message) => message.role === "tool"));
  } finally {
    await new Promise((resolve) => {
      modelServer.close(() => resolve(undefined));
      modelServer.closeAllConnections?.();
    });
    await fs.rm(home, { recursive: true, force: true });
  }
});
