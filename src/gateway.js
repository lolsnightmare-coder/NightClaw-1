import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { localDayKey } from "./mission.js";
import { captureScreenshot, runKeyboardAction, runMouseAction } from "./desktop.js";
import { readLoopState } from "./loop-state.js";
import { summarizeQuota } from "./quota.js";
import { readJsonFile, readTextFile, sanitizeId, tailText, writeJsonFile } from "./util.js";
import { createPluginManager } from "./plugins/runtime.js";
import { createSkillManager } from "./skills/runtime.js";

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
 * Read the full request body as text.
 * @param {http.IncomingMessage} req
 * @returns {Promise<string>}
 */
function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * Shorten a tool argument string for display.
 * @param {unknown} value
 * @returns {string}
 */
function shortArgs(value) {
  let text = "";
  if (typeof value === "string") {
    text = value.trim();
    try {
      const parsed = JSON.parse(text);
      text = JSON.stringify(parsed);
    } catch {
      // Keep the raw text.
    }
  } else if (value && typeof value === "object") {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  } else if (value !== undefined && value !== null) {
    text = String(value);
  }
  return text.length > 140 ? `${text.slice(0, 139)}…` : text;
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
  const plugins = createPluginManager({ pluginsDir: path.join(paths.stateDir, "plugins"), env, now });
  await plugins.init().catch(() => {});
  const skills = createSkillManager({ skillsDir: path.join(paths.stateDir, "skills"), env, now });
  await skills.init().catch(() => {});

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
      gateway: {
        host,
        port: actualPort,
      },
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

  const chatPayload = async (limit = 200) => {
    const nowMs = now();
    const dayKey = localDayKey(nowMs);
    const state = await readLoopState(paths.stateFile);
    const sessionId = state?.sessionId ?? null;
    const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 200;
    let messages = [];
    if (sessionId) {
      const transcriptFile = path.join(paths.sessionsDir, `${sanitizeId(sessionId)}.json`);
      const transcript = await readJsonFile(transcriptFile, null);
      const raw = Array.isArray(transcript?.messages) ? transcript.messages : [];
      const filtered = raw.filter(
        (message) => message && typeof message === "object" && message.role !== "system",
      );
      const sliced = filtered.slice(-safeLimit);
      messages = sliced.map((message) => {
        const role = String(message.role ?? "");
        const text =
          typeof message.content === "string"
            ? message.content
            : message.content === null || message.content === undefined
              ? ""
              : String(message.content);
        const time =
          typeof message.createdAt === "number"
            ? message.createdAt
            : typeof transcript?.updatedAt === "number"
              ? transcript.updatedAt
              : null;
        const entry = { role, text, time };
        if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
          entry.toolCalls = message.tool_calls.map((call) => ({
            name: String(call?.function?.name ?? call?.name ?? ""),
            args: shortArgs(call?.function?.arguments),
          }));
        }
        if (role === "tool" && typeof message.name === "string") {
          entry.name = message.name;
        }
        if (typeof message.tool_call_id === "string") {
          entry.toolCallId = message.tool_call_id;
        }
        return entry;
      });
    }
    return {
      dayKey,
      sessionId,
      updatedAt: nowMs,
      messages,
      history: Array.isArray(state?.history) ? state.history : [],
    };
  };

  const captureScreen = async () => {
    await fs.mkdir(paths.screenshotsDir, { recursive: true });
    const outputPath = path.join(paths.screenshotsDir, `screen-${Date.now()}-${Math.random().toString(16).slice(2)}.png`);
    try {
      await captureScreenshot({ outputPath, env, platform: process.platform });
      const buffer = await fs.readFile(outputPath);
      return buffer;
    } finally {
      await fs.rm(outputPath, { force: true }).catch(() => undefined);
    }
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
      const chatGetPaths = new Set(["/api/chat", "/api/transcript", "/api/messages", "/api/conversation"]);
      const chatPostPaths = new Set([
        "/api/chat",
        "/api/chat/send",
        "/api/message",
        "/api/messages",
        "/api/send",
      ]);
      if (method === "GET" && chatGetPaths.has(pathname)) {
        const urlLimit = Number(url.searchParams.get("limit"));
        sendJson(res, 200, await chatPayload(Number.isFinite(urlLimit) && urlLimit > 0 ? urlLimit : 200));
        return;
      }
      if (method === "POST" && chatPostPaths.has(pathname)) {
        let body = {};
        try {
          const raw = await readRequestBody(req);
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        const text = String(
          body?.text ?? body?.message ?? body?.content ?? body?.input ?? "",
        ).trim();
        if (!text) {
          sendJson(res, 400, { error: "message is required" });
          return;
        }
        const existing = await readJsonFile(paths.chatInputFile, []);
        const list = Array.isArray(existing) ? existing : [];
        list.push({ text, at: Date.now() });
        await writeJsonFile(paths.chatInputFile, list);
        sendJson(res, 200, { ok: true, queued: true, count: list.length });
        return;
      }
      if (method === "POST" && chatGetPaths.has(pathname)) {
        sendJson(res, 405, { error: "method not allowed" });
        return;
      }
      const screenClickPaths = new Set(["/api/screen/click", "/api/click"]);
      const screenTypePaths = new Set(["/api/screen/type", "/api/type", "/api/screen/type-text"]);
      if (method === "GET" && pathname === "/api/screen") {
        try {
          const buffer = await captureScreen();
          res.writeHead(200, {
            "Content-Type": "image/png",
            "Content-Length": buffer.length,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(buffer);
        } catch (error) {
          sendJson(res, 503, {
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
      if (method === "POST" && screenClickPaths.has(pathname)) {
        let body = {};
        try {
          const raw = await readRequestBody(req);
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        const x = Number(body?.x);
        const y = Number(body?.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          sendJson(res, 400, { error: "x and y are required" });
          return;
        }
        try {
          await runMouseAction({
            params: { action: "click", x: Math.trunc(x), y: Math.trunc(y) },
            env,
            platform: process.platform,
          });
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      const screenMovePaths = new Set(["/api/screen/move", "/api/move"]);
      if (method === "POST" && screenMovePaths.has(pathname)) {
        let body = {};
        try {
          const raw = await readRequestBody(req);
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        const x = Number(body?.x);
        const y = Number(body?.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          sendJson(res, 400, { error: "x and y are required" });
          return;
        }
        try {
          await runMouseAction({ params: { action: "move", x: Math.trunc(x), y: Math.trunc(y) }, env, platform: process.platform });
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      const screenDragPaths = new Set(["/api/screen/drag", "/api/drag"]);
      if (method === "POST" && screenDragPaths.has(pathname)) {
        let body = {};
        try {
          const raw = await readRequestBody(req);
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        const from = body?.from && typeof body.from === "object" ? body.from : { x: body?.x1 ?? body?.fromX, y: body?.y1 ?? body?.fromY };
        const to = body?.to && typeof body.to === "object" ? body.to : { x: body?.x2 ?? body?.toX ?? body?.x, y: body?.y2 ?? body?.toY ?? body?.y };
        const fromX = Number(from?.x);
        const fromY = Number(from?.y);
        const toX = Number(to?.x);
        const toY = Number(to?.y);
        if (![fromX, fromY, toX, toY].every(Number.isFinite)) {
          sendJson(res, 400, { error: "from and to coordinates are required" });
          return;
        }
        try {
          await runMouseAction({ params: { action: "drag", from: { x: Math.trunc(fromX), y: Math.trunc(fromY) }, to: { x: Math.trunc(toX), y: Math.trunc(toY) } }, env, platform: process.platform });
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      const screenDoubleClickPaths = new Set(["/api/screen/double-click", "/api/double-click"]);
      if (method === "POST" && screenDoubleClickPaths.has(pathname)) {
        let body = {};
        try {
          const raw = await readRequestBody(req);
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        const x = Number(body?.x);
        const y = Number(body?.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          sendJson(res, 400, { error: "x and y are required" });
          return;
        }
        try {
          await runMouseAction({ params: { action: "double_click", x: Math.trunc(x), y: Math.trunc(y) }, env, platform: process.platform });
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (method === "POST" && screenTypePaths.has(pathname)) {
        let body = {};
        try {
          const raw = await readRequestBody(req);
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        const text = String(body?.text ?? body?.message ?? body?.content ?? "").trim();
        if (!text) {
          sendJson(res, 400, { error: "text is required" });
          return;
        }
        try {
          await runKeyboardAction({
            params: { action: "type", text },
            env,
            platform: process.platform,
          });
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (method === "GET" && screenClickPaths.has(pathname)) {
        sendJson(res, 405, { error: "method not allowed" });
        return;
      }
      if (method === "GET" && screenTypePaths.has(pathname)) {
        sendJson(res, 405, { error: "method not allowed" });
        return;
      }
      if (method === "GET" && chatPostPaths.has(pathname) && !chatGetPaths.has(pathname)) {
        sendJson(res, 405, { error: "method not allowed" });
        return;
      }
      if (pathname === "/api/loop/start" || pathname === "/api/loop/stop") {
        sendJson(res, 405, { error: "method not allowed" });
        return;
      }
      // plugins
      if (method === "GET" && pathname === "/api/plugins") {
        sendJson(res, 200, { plugins: plugins.list() });
        return;
      }
      if (method === "POST" && pathname === "/api/plugins/install") {
        let body = {};
        try {
          const raw = await readRequestBody(req);
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        try {
          const plugin = body?.url
            ? await plugins.installFromGit(String(body.url))
            : await plugins.installFromPath(String(body?.path || ""));
          sendJson(res, 200, { ok: true, plugin: plugins.list().find((p) => p.id === plugin.id) });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      const pluginEnableMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/enable$/);
      if (method === "POST" && pluginEnableMatch) {
        try {
          await plugins.enable(decodeURIComponent(pluginEnableMatch[1]));
          sendJson(res, 200, { ok: true, plugins: plugins.list() });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      const pluginDisableMatch = pathname.match(/^\/api\/plugins\/([^/]+)\/disable$/);
      if (method === "POST" && pluginDisableMatch) {
        try {
          await plugins.disable(decodeURIComponent(pluginDisableMatch[1]));
          sendJson(res, 200, { ok: true, plugins: plugins.list() });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      const pluginRemoveMatch = pathname.match(/^\/api\/plugins\/([^/]+)$/);
      if (method === "DELETE" && pluginRemoveMatch) {
        try {
          await plugins.remove(decodeURIComponent(pluginRemoveMatch[1]));
          sendJson(res, 200, { ok: true, plugins: plugins.list() });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      // skills marketplace
      if (method === "GET" && pathname === "/api/skills") {
        sendJson(res, 200, { skills: skills.list() });
        return;
      }
      if (method === "GET" && pathname === "/api/skills/search") {
        const url = new URL(req.url || pathname, `http://${host}:${actualPort}`);
        const q = url.searchParams.get("q") || "";
        try {
          const result = await skills.search(q);
          sendJson(res, 200, result);
        } catch (error) {
          sendJson(res, 500, { error: error instanceof Error ? error.message : String(error), results: [], errors: [String(error)] });
        }
        return;
      }
      if (method === "POST" && pathname === "/api/skills/install") {
        let body = {};
        try {
          const raw = await readRequestBody(req);
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        try {
          const skill = await skills.install(body?.source ?? body);
          sendJson(res, 200, { ok: true, skill: skills.list().find((s) => s.name === skill.name) });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (method === "POST" && pathname === "/api/skills/create") {
        let body = {};
        try {
          const raw = await readRequestBody(req);
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        try {
          const skill = await skills.create(body || {});
          sendJson(res, 200, { ok: true, skill: skills.list().find((s) => s.name === skill.name) });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (method === "POST" && pathname === "/api/skills/toggle") {
        let body = {};
        try {
          const raw = await readRequestBody(req);
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        try {
          await skills.toggle(String(body?.name || ""), Boolean(body?.enabled));
          sendJson(res, 200, { ok: true, skills: skills.list() });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      const skillDeleteMatch = pathname.match(/^\/api\/skills\/([^/]+)$/);
      if (method === "DELETE" && skillDeleteMatch) {
        try {
          await skills.remove(decodeURIComponent(skillDeleteMatch[1]));
          sendJson(res, 200, { ok: true, skills: skills.list() });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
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
