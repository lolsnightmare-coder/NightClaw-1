import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createLoopPaths,
  loadConfig,
  redactConfig,
  resolvePaths,
} from "./config.js";
import { readJsonFile, readTextFile } from "./util.js";
import { extractMission } from "./mission.js";
import { readLoopState } from "./loop-state.js";
import { runNightclawLoop } from "./loop.js";
import { runAgentTurn } from "./agent.js";
import { startControlUiServer } from "./gateway.js";
import { summarizeQuota } from "./quota.js";
import { TOOL_DEFINITIONS } from "./tools.js";

const PACKAGE_FILE = fileURLToPath(new URL("../package.json", import.meta.url));

const HELP = `NightClaw — autonomous coding agent and Control UI

Usage:
  nightclaw <command> [options]

Commands:
  loop run [options]      Run the persistent daily agent loop
  loop status [options]   Show loop state and quota hours
  loop reset [options]    Remove loop state (memory notes stay safe)
  gateway [options]       Start the Control UI server (dark mode default)
  status [options]        Show config, migration and loop status
  config path             Print the config file path
  config show [--json]    Print the effective config (API key hidden)
  tools list [--json]     List agent tools
  version                 Print the version
  help                    Show this help

Loop run options:
  --mission-file <file>   Mission file with YOUR MISSION (default: config loop.missionFile, AGENTS.md)
  --state-dir <dir>       Loop state folder (default: ~/.nightclaw/nightclaw-loop)
  --log <file>            Decision log file
  --stop-file <file>      Stop file path
  --session-prefix <name> Session id prefix (default: nightclaw-loop)
  --turn-timeout <sec>    Per-turn timeout in seconds (default: 900)
  --idle-ms <ms>          Idle delay between turns (default: 2000)
  --max-turns <count>     Maximum turns before stopping (0 = unlimited)
  --once                  Run one turn and stop
  --model <name>          Model name override
  --base-url <url>        OpenAI-compatible model base URL
  --api-key <key>         Model API key
  --workspace <dir>       Workspace folder override
  --exit-on-stop          Exit at a stop marker instead of waiting for the wake time
  --json                  Print the final result as JSON

Gateway options:
  --host <host>           Bind host (default: 127.0.0.1)
  --port <port>           Bind port (default: 18789)
  --state-dir <dir>       Loop state folder
  --workspace <dir>       Workspace folder override
`;

/**
 * @param {string} name
 * @returns {string}
 */
function toCamel(name) {
  return name
    .replace(/^--/u, "")
    .replace(/-([a-z])/gu, (_match, letter) => letter.toUpperCase());
}

/**
 * @param {string[]} args
 * @param {{ strings?: string[], booleans?: string[] }} [spec]
 */
function parseCommandArgs(args, spec = {}) {
  const strings = new Set(spec.strings ?? []);
  const booleans = new Set(spec.booleans ?? []);
  /** @type {Record<string, any>} */
  const options = {};
  /** @type {string[]} */
  const positionals = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === "-h" || token === "--help") {
      options.help = true;
      continue;
    }
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const equals = token.indexOf("=");
    const name = equals >= 0 ? token.slice(0, equals) : token;
    const inline = equals >= 0 ? token.slice(equals + 1) : undefined;
    if (!strings.has(name) && !booleans.has(name)) {
      throw new Error(`Unknown option: ${name}`);
    }
    if (booleans.has(name)) {
      options[toCamel(name)] = inline === undefined ? true : inline !== "false";
      continue;
    }
    const value = inline ?? args[index + 1];
    if (value === undefined) {
      throw new Error(`Option ${name} needs a value`);
    }
    if (inline === undefined) {
      index += 1;
    }
    options[toCamel(name)] = value;
  }
  return { options, positionals };
}

/**
 * @param {any} event
 * @returns {string}
 */
function formatLoopEvent(event) {
  switch (event?.type) {
    case "turn-start":
      return `[loop] turn ${event.turn} start session=${event.sessionId}`;
    case "turn-complete":
      return `[loop] turn ${event.turn} done marker=${event.marker ?? "-"} ${event.output ?? ""}`;
    case "turn-error":
      return `[loop] turn ${event.turn} error (${event.timedOut ? "timeout" : "failed"}): ${event.error}; retry in ${event.retryInMs}ms`;
    case "day-reset":
      return `[loop] day reset ${event.previousDayKey} -> ${event.dayKey} session=${event.sessionId}`;
    case "rest-start":
      return `[loop] rest until ${new Date(event.wakeAt).toISOString()} (${event.reason})`;
    case "rest-end":
      return `[loop] rest ended at ${new Date(event.at).toISOString()}`;
    case "stop":
      return `[loop] stop reason=${event.reason}${event.wakeAt ? ` wake=${new Date(event.wakeAt).toISOString()}` : ""}`;
    case "idle":
      return `[loop] idle ${event.sleepMs}ms`;
    default:
      return `[loop] ${JSON.stringify(event)}`;
  }
}

/**
 * @param {any} state
 * @param {any} config
 */
function loopStatusPayload(state, config) {
  const quota = summarizeQuota(
    { workMsToday: state?.workMsToday ?? 0, workMsTotal: state?.workMsTotal ?? 0 },
    config?.loop,
  );
  return { state: state ?? null, quota };
}

/**
 * @param {string[]} args
 * @param {{ stdout: NodeJS.WritableStream, stderr: NodeJS.WritableStream, env: NodeJS.ProcessEnv, cwd: string, homedir: string, version: string }} context
 */
async function runLoopCommand(args, context) {
  const { stdout, stderr, env, cwd, homedir } = context;
  const out = (/** @type {string} */ line) => stdout.write(`${line}\n`);
  const err = (/** @type {string} */ line) => stderr.write(`${line}\n`);
  const subcommand = args[0];
  const rest = args.slice(1);
  const loopHelp = () => out(HELP);

  if (subcommand === "run") {
    const { options } = parseCommandArgs(rest, {
      strings: [
        "--mission-file",
        "--state-dir",
        "--log",
        "--stop-file",
        "--session-prefix",
        "--turn-timeout",
        "--idle-ms",
        "--max-turns",
        "--model",
        "--base-url",
        "--api-key",
        "--workspace",
      ],
      booleans: ["--once", "--json", "--exit-on-stop"],
    });
    if (options.help) {
      loopHelp();
      return 0;
    }
    const loaded = await loadConfig({ env, homedir, cwd });
    const { config } = loaded;
    if (loaded.migration?.migrated) {
      (options.json ? err : out)(`Migrated legacy settings into ${loaded.paths.home}`);
    }
    if (options.workspace) {
      config.loop.workspaceDir = path.resolve(cwd, options.workspace);
    }
    if (options.model) {
      config.model.model = options.model;
    }
    if (options.baseUrl) {
      config.model.baseUrl = options.baseUrl;
    }
    if (options.apiKey) {
      config.model.apiKey = options.apiKey;
    }
    if (options.sessionPrefix) {
      config.agent.sessionPrefix = options.sessionPrefix;
    }
    const stateDir = options.stateDir
      ? path.resolve(cwd, options.stateDir)
      : loaded.paths.loopStateDir;
    const paths = createLoopPaths(stateDir, config);
    if (options.log) {
      paths.logFile = path.resolve(cwd, options.log);
    }
    if (options.stopFile) {
      paths.stopFile = path.resolve(cwd, options.stopFile);
    }
    const missionFile = path.resolve(
      cwd,
      options.missionFile ?? config.loop.missionFile ?? "AGENTS.md",
    );
    const rawMission = await readTextFile(missionFile, null);
    if (rawMission === null) {
      err(`Cannot read mission file ${missionFile}`);
      return 1;
    }
    const mission = extractMission(rawMission);
    if (!mission) {
      err(`No mission prompt found in ${missionFile}`);
      return 1;
    }
    const turnTimeoutSeconds = Number(options.turnTimeout ?? config.agent.turnTimeoutSeconds ?? 900);
    const turnTimeoutMs = Number.isFinite(turnTimeoutSeconds)
      ? Math.max(1, turnTimeoutSeconds) * 1000
      : 900_000;
    const idleMsInput = options.idleMs !== undefined ? Number(options.idleMs) : config.loop.idleMs;
    const idleMs = Number.isFinite(idleMsInput) ? Math.max(0, idleMsInput) : 2000;
    const maxTurnsInput = options.maxTurns !== undefined ? Number(options.maxTurns) : 0;
    const maxTurns = Number.isFinite(maxTurnsInput) ? Math.max(0, Math.trunc(maxTurnsInput)) : 0;
    const waitForWake = options.once
      ? false
      : options.exitOnStop
        ? false
        : config.loop.waitForWake !== false;

    const controller = new AbortController();
    const onSignal = () => controller.abort();
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    try {
      const result = await runNightclawLoop({
        config,
        paths,
        mission,
        turnTimeoutMs,
        idleMs,
        maxTurns,
        once: options.once === true,
        waitForWake,
        signal: controller.signal,
        onEvent: (event) => {
          if (options.json !== true) {
            out(formatLoopEvent(event));
          }
        },
        runTurn: (request) =>
          runAgentTurn({
            config,
            paths,
            sessionId: request.sessionId,
            message: request.message,
            timeoutMs: request.timeoutMs,
            signal: controller.signal,
            env,
            cwd: config.loop.workspaceDir || cwd,
            homedir,
          }),
      });
      if (options.json === true) {
        out(JSON.stringify(result, null, 2));
      } else {
        out(
          `NightClaw loop stopped: ${result.reason} session=${result.sessionId} turns=${result.turnsRun}` +
            (result.state.wakeAt
              ? ` wake=${new Date(result.state.wakeAt).toISOString()}`
              : ""),
        );
      }
      return 0;
    } finally {
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
    }
  }

  if (subcommand === "status") {
    const { options } = parseCommandArgs(rest, {
      strings: ["--state-dir"],
      booleans: ["--json"],
    });
    if (options.help) {
      loopHelp();
      return 0;
    }
    const loaded = await loadConfig({ env, homedir, cwd });
    const stateDir = options.stateDir
      ? path.resolve(cwd, options.stateDir)
      : loaded.paths.loopStateDir;
    const paths = createLoopPaths(stateDir, loaded.config);
    const state = await readLoopState(paths.stateFile);
    const payload = {
      configPath: loaded.paths.configPath,
      stateDir,
      stateFile: paths.stateFile,
      logFile: paths.logFile,
      memoryFile: paths.memoryFile,
      memoryDir: paths.memoryDir,
      progressFile: paths.progressFile,
      stopFile: paths.stopFile,
      ...loopStatusPayload(state, loaded.config),
    };
    if (options.json === true) {
      out(JSON.stringify(payload));
      return 0;
    }
    if (!state) {
      out(`No NightClaw loop state yet at ${paths.stateFile}`);
      return 0;
    }
    const quota = payload.quota;
    out(
      [
        `state=${paths.stateFile}`,
        `day=${state.dayKey} session=${state.sessionId}`,
        `turnsToday=${state.turnsToday} turnsTotal=${state.turnsTotal}`,
        `hoursToday=${quota.hoursToday.toFixed(2)}h (${quota.dailyHoursMin}-${quota.dailyHoursMax}h quota)`,
        `hoursTotal=${quota.hoursTotal.toFixed(2)}h (${quota.totalHoursGoal}h goal)`,
        `lastStop=${state.stopReason ?? "none"}`,
        `wakeAt=${state.wakeAt ? new Date(state.wakeAt).toISOString() : "none"}`,
        `restingUntil=${state.restingUntil ? new Date(state.restingUntil).toISOString() : "none"}`,
        `lastError=${state.lastError ?? "none"}`,
      ].join("\n"),
    );
    return 0;
  }

  if (subcommand === "reset") {
    const { options } = parseCommandArgs(rest, {
      strings: ["--state-dir"],
      booleans: ["--json"],
    });
    if (options.help) {
      loopHelp();
      return 0;
    }
    const loaded = await loadConfig({ env, homedir, cwd, migrate: false });
    const stateDir = options.stateDir
      ? path.resolve(cwd, options.stateDir)
      : loaded.paths.loopStateDir;
    const paths = createLoopPaths(stateDir, loaded.config);
    await fs.rm(paths.stateFile, { force: true });
    out(`Removed ${paths.stateFile}`);
    return 0;
  }

  if (!subcommand || subcommand === "help" || subcommand === "--help" || subcommand === "-h") {
    loopHelp();
    return 0;
  }
  err(`Unknown loop command: ${subcommand}`);
  return 2;
}

/**
 * @param {string[]} args
 * @param {{ stdout: NodeJS.WritableStream, stderr: NodeJS.WritableStream, env: NodeJS.ProcessEnv, cwd: string, homedir: string, version: string }} context
 */
async function runGatewayCommand(args, context) {
  const { stdout, env, cwd, homedir } = context;
  const out = (/** @type {string} */ line) => stdout.write(`${line}\n`);
  const { options } = parseCommandArgs(args, {
    strings: ["--host", "--port", "--state-dir", "--workspace"],
    booleans: ["--json"],
  });
  if (options.help) {
    out(HELP);
    return 0;
  }
  const loaded = await loadConfig({ env, homedir, cwd });
  const { config } = loaded;
  if (options.workspace) {
    config.loop.workspaceDir = path.resolve(cwd, options.workspace);
  }
  if (options.host) {
    config.gateway.host = String(options.host);
  }
  if (options.port !== undefined) {
    const port = Number(options.port);
    if (!Number.isFinite(port) || port < 0 || port > 65535) {
      throw new Error("--port must be a number from 0 to 65535");
    }
    config.gateway.port = port;
  }
  const stateDir = options.stateDir
    ? path.resolve(cwd, options.stateDir)
    : loaded.paths.loopStateDir;
  const paths = createLoopPaths(stateDir, config);
  if (loaded.migration?.migrated) {
    out(`Migrated legacy settings into ${loaded.paths.home}`);
  }
  const started = await startControlUiServer({
    config,
    paths,
    env,
    host: config.gateway.host,
    port: config.gateway.port,
    configPath: loaded.paths.configPath,
  });
  out(`NightClaw Control UI: ${started.url}`);
  out(`Config: ${loaded.paths.configPath}`);
  out(`State folder: ${paths.stateDir}`);
  out("Press Ctrl+C to stop.");
  await new Promise((resolve) => {
    const shutdown = async () => {
      process.removeListener("SIGINT", shutdown);
      process.removeListener("SIGTERM", shutdown);
      await started.close();
      resolve(undefined);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    started.server.once("close", () => resolve(undefined));
  });
  return 0;
}

/**
 * @param {string[]} argv
 * @param {any} [io]
 */
export async function main(argv, io = {}) {
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();
  const homedir = io.homedir ?? os.homedir();
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const out = (/** @type {string} */ line) => stdout.write(`${line}\n`);
  const err = (/** @type {string} */ line) => stderr.write(`${line}\n`);
  const pkg = await readJsonFile(PACKAGE_FILE, { version: "0.0.0" });
  const version = String(pkg?.version ?? "0.0.0");
  const context = { stdout, stderr, env, cwd, homedir, version };
  const args = argv.slice();
  const command = args.shift();

  if (!command || command === "help" || command === "--help" || command === "-h") {
    out(HELP);
    return 0;
  }
  if (command === "version" || command === "--version" || command === "-v") {
    out(`NightClaw ${version}`);
    return 0;
  }
  if (command === "loop") {
    return runLoopCommand(args, context);
  }
  if (command === "gateway" || command === "serve" || command === "ui") {
    return runGatewayCommand(args, context);
  }
  if (command === "status") {
    const { options } = parseCommandArgs(args, {
      strings: ["--state-dir"],
      booleans: ["--json"],
    });
    const loaded = await loadConfig({ env, homedir, cwd });
    const stateDir = options.stateDir
      ? path.resolve(cwd, options.stateDir)
      : loaded.paths.loopStateDir;
    const paths = createLoopPaths(stateDir, loaded.config);
    const state = await readLoopState(paths.stateFile);
    const payload = {
      app: "NightClaw",
      version,
      configPath: loaded.paths.configPath,
      home: loaded.paths.home,
      stateDir: loaded.paths.stateDir,
      configExists: loaded.configExists,
      migration: loaded.migration,
      loopState: loopStatusPayload(state, loaded.config),
      paths: {
        stateFile: paths.stateFile,
        logFile: paths.logFile,
        memoryFile: paths.memoryFile,
        memoryDir: paths.memoryDir,
        progressFile: paths.progressFile,
        stopFile: paths.stopFile,
        sessionsDir: paths.sessionsDir,
        screenshotsDir: paths.screenshotsDir,
      },
    };
    if (options.json === true) {
      out(JSON.stringify(payload));
      return 0;
    }
    const quota = payload.loopState.quota;
    out(
      [
        `NightClaw ${version}`,
        `config=${loaded.paths.configPath} exists=${loaded.configExists}`,
        `home=${loaded.paths.home}`,
        `migrated=${loaded.migration?.migrated === true}`,
        `stateDir=${paths.stateDir}`,
        `session=${state?.sessionId ?? "none"}`,
        `hoursToday=${quota.hoursToday.toFixed(2)}h hoursTotal=${quota.hoursTotal.toFixed(2)}h`,
        `stopReason=${state?.stopReason ?? "none"}`,
      ].join("\n"),
    );
    return 0;
  }
  if (command === "config") {
    const subcommand = args[0] ?? "path";
    const { options } = parseCommandArgs(args.slice(1), { booleans: ["--json"] });
    if (subcommand === "path") {
      const paths = resolvePaths(env, homedir, cwd);
      out(paths.configPath);
      return 0;
    }
    if (subcommand === "show") {
      const loaded = await loadConfig({ env, homedir, cwd });
      out(JSON.stringify(redactConfig(loaded.config), null, 2));
      return 0;
    }
    err(`Unknown config command: ${subcommand}`);
    return 2;
  }
  if (command === "tools") {
    const subcommand = args[0] ?? "list";
    parseCommandArgs(args.slice(1), { booleans: ["--json"] });
    if (subcommand !== "list") {
      err(`Unknown tools command: ${subcommand}`);
      return 2;
    }
    if (args.includes("--json")) {
      out(JSON.stringify(TOOL_DEFINITIONS, null, 2));
      return 0;
    }
    for (const tool of TOOL_DEFINITIONS) {
      const description = String(tool.function.description ?? "").split("\n")[0];
      out(`${tool.function.name}: ${description}`);
    }
    return 0;
  }
  err(`Unknown command: ${command}`);
  err("Run nightclaw --help for the command list.");
  return 2;
}
