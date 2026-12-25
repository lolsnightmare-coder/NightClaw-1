import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { localDayKey } from "./mission.js";
import { readLoopState } from "./loop-state.js";
import { summarizeQuota } from "./quota.js";
import { readJsonFile, readTextFile, tailText } from "./util.js";

const UI_DIR = fileURLToPath(new URL("../ui", import.meta.url));
const PACKAGE_FILE = fileURLToPath(new URL("../package.json", import.meta.url));
const ENTRY_FILE = fileURLToPath(new URL("../nightclaw.mjs", import.meta.url));
const MAX_NOTE_CHARS = 6000;

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {string} contentType
 * @param {string} body
 */
function sendText(res, status, contentType, body) {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(body);
}

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {any} payload
 */
function sendJson(res, status, payload) {
  sendText(res, status, "application/json; charset=utf-8", `${JSON.stringify(payload, null, 2)}\n`);
}

/**
 * @param {any} options
 */
export function createLoopController(options) {
  const config = options.config;
  const paths = options.paths;
  const env = options.env ?? process.env;
  const spawnFn = options.spawnLoop ?? spawn;
  const entryPath = options.entryPath ?? ENTRY_FILE;
  const configPath = options.configPath ?? config.configPath ?? env.NIGHTCLAW_CONFIG_PATH;
  /** @type {{ running: boolean, pid: number | null, startedAt: number | null, error: string | null }} */
  let info = { running: false, pid: null, startedAt: null, error: null };
  /** @type {any} */
  let child = null;

  const start = () => {
    if (info.running) {
      return { started: false, ...info };
    }
    let spawned;
    try {
      spawned = spawnFn(process.execPath, [entryPath, "loop", "run"], {
        cwd: config.loop.workspaceDir,
        env: {
          ...env,
          NIGHTCLAW_LOOP_STATE_DIR: paths.stateDir,
          NIGHTCLAW_WORKSPACE_DIR: config.loop.workspaceDir,
          ...(configPath ? { NIGHTCLAW_CONFIG_PATH: configPath } : {}),
        },
        stdio: "ignore",
      });
    } catch (error) {
      info = { running: false, pid: null, startedAt: null, error: error instanceof Error ? error.message : String(error) };
      return { started: false, ...info };
    }
    child = spawned;
    info = { running: true, pid: typeof spawned?.pid === "number" ? spawned.pid : null, startedAt: Date.now(), error: null };
    spawned?.on?.("exit", () => {
      if (child === spawned) {
        child = null;
        info = { ...info, running: false, pid: null };
      }
    });
    spawned?.on?.("error", (error) => {
      if (child === spawned) {
        child = null;
        info = { running: false, pid: null, startedAt: null, error: error instanceof Error ? error.message : String(error) };
      }
    });
    return { started: true, ...info };
  };

  const stop = () => {
    if (!child || !info.running) {
      return { stopped: false, ...info };
    }
    try {
      child.kill("SIGTERM");
    } catch (error) {
      info = { ...info, error: error instanceof Error ? error.message : String(error) };
    }
    return { stopped: true, ...info };
  };

  const status = () => ({ ...info });

  const kill = () => {
    if (child && info.running) {
      try {
        child.kill("SIGTERM");
      } catch {
        // The child already exited.
      }
    }
  };

  return { start, stop, status, kill };
}

/**
 * Start the NightClaw Control UI HTTP server.
 * @param {{
 *   config: any,
 *   paths: any,
 *   env?: NodeJS.ProcessEnv,
 *   host?: string,
 *   port?: number,
 *   now?: () => number,
 *   spawnLoop?: any,
 *   entryPath?: string,
 *   configPath?: string
 * }} options
 */
export async function startControlUiServer(options) {
  const config = options.config;
  const paths = options.paths;
  const env = options.env ?? process.env;
  const host = options.host ?? config.gateway.host ?? "127.0.0.1";
  const port = options.port ?? config.gateway.port ?? 18789;
  const now = options.now ?? Date.now;

  const [indexTemplate, appJs, logoSvg, pkg] = await Promise.all([
    fs.readFile(path.join(UI_DIR, "index.html"), "utf8"),
    fs.readFile(path.join(UI_DIR, "app.js"), "utf8"),
    fs.readFile(path.join(UI_DIR, "nightclaw-logo.svg"), "utf8"),
    readJsonFile(PACKAGE_FILE, { version: "0.0.0" }),
  ]);
  const indexHtml = indexTemplate.replace("<!--NIGHTCLAW_LOGO-->", logoSvg.trim());
  const version = String(pkg?.version ?? "0.0.0");
  const controller = createLoopController({
    config,
    paths,
    env,
    spawnLoop: options.spawnLoop,
    entryPath: options.entryPath,
    configPath: options.configPath,
  });

  const statusPayload = async () => {
    const nowMs = now();
    const dayKey = localDayKey(nowMs);
    const state = await readLoopState(paths.stateFile);
    const quota = summarizeQuota(
      { workMsToday: state?.workMsToday ?? 0, workMsTotal: state?.workMsTotal ?? 0 },
      config.loop,
    );
    return {
      app: "NightClaw",
      version,
      now: new Date(nowMs).toISOString(),
      dayKey,
      sessionId: state?.sessionId ?? null,
      state: state ?? null,
      hoursToday: quota.hoursToday,
      hoursTotal: quota.hoursTotal,
      quota,
      loopProcess: controller.status(),
      model: {
        provider: config.model.provider,
        model: config.model.model,
        baseUrl: config.model.baseUrl,
      },
      workspaceDir: config.loop.workspaceDir,
      configPath: paths.configPath,
      paths: {
        stateDir: paths.stateDir,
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
  };

  const notesPayload = async () => {
    const dayKey = localDayKey(now());
    const dailyFile = path.join(paths.memoryDir, `${dayKey}.md`);
    const [memoryNote, progress, daily, log] = await Promise.all([
      readTextFile(paths.memoryFile, ""),
      readTextFile(paths.progressFile, ""),
      readTextFile(dailyFile, ""),
      readTextFile(paths.logFile, ""),
    ]);
    return {
      dayKey,
      files: {
        memoryNote: { path: paths.memoryFile, content: tailText(memoryNote ?? "", MAX_NOTE_CHARS) },
        progress: { path: paths.progressFile, content: tailText(progress ?? "", MAX_NOTE_CHARS) },
        daily: { path: dailyFile, content: tailText(daily ?? "", MAX_NOTE_CHARS) },
        log: { path: paths.logFile, content: tailText(log ?? "", MAX_NOTE_CHARS) },
      },
    };
  };

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      const url = new URL(req.url ?? "/", "http://localhost");
      const pathname = url.pathname;

      if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        sendText(res, 200, "text/html; charset=utf-8", indexHtml);
        return;
      }
      if (method === "GET" && pathname === "/app.js") {
        sendText(res, 200, "text/javascript; charset=utf-8", appJs);
        return;
      }
      if (method === "GET" && (pathname === "/nightclaw-logo.svg" || pathname === "/favicon.svg")) {
        sendText(res, 200, "image/svg+xml; charset=utf-8", logoSvg);
        return;
      }
      if (method === "GET" && pathname === "/healthz") {
        sendJson(res, 200, { ok: true, app: "NightClaw", version });
        return;
      }
      if (method === "GET" && pathname === "/api/status") {
        sendJson(res, 200, await statusPayload());
        return;
      }
      if (method === "GET" && pathname === "/api/notes") {
        sendJson(res, 200, await notesPayload());
        return;
      }
      if (method === "POST" && pathname === "/api/loop/start") {
        sendJson(res, 200, controller.start());
        return;
      }
      if (method === "POST" && pathname === "/api/loop/stop") {
        sendJson(res, 200, controller.stop());
        return;
      }
      if (pathname === "/api/loop/start" || pathname === "/api/loop/stop") {
        sendJson(res, 405, { error: "method not allowed" });
        return;
      }
      sendJson(res, 404, { error: "not found" });
    } catch (error) {
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(undefined));
  });
  const address = server.address();
  const actualPort = address && typeof address === "object" ? address.port : port;
  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const url = `http://${displayHost}:${actualPort}`;

  return {
    server,
    url,
    host,
    port: actualPort,
    loopController: controller,
    close: () =>
      new Promise((resolve) => {
        controller.kill();
        server.close(() => resolve(undefined));
        server.closeAllConnections?.();
      }),
  };
}
