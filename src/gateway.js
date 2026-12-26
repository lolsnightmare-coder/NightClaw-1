import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
import path from "node:path";
import { fileURLToPath } from "node:url";
import { localDayKey } from "./mission.js";
import { captureScreenshot, runKeyboardAction, runMouseAction } from "./desktop.js";
import { readLoopState } from "./loop-state.js";
import { summarizeQuota } from "./quota.js";
import { readJsonFile, readTextFile, sanitizeId, tailText, writeJsonFile } from "./util.js";
import { redactConfig } from "./config.js";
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

  const configPath = options.configPath ?? config.configPath ?? env.NIGHTCLAW_CONFIG_PATH ?? path.join(paths.home ?? paths.stateDir, "nightclaw.json");
  const readRawConfig = async () => {
    try {
      const parsed = JSON.parse(await fs.readFile(configPath, "utf8"));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };
  const writeRawConfig = async (raw) => {
    await fs.mkdir(path.dirname(configPath), { recursive: true });
    await fs.writeFile(configPath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
  };
  const ensureToken = async () => {
    if (typeof config.gateway.token === "string" && config.gateway.token) return config.gateway.token;
    const raw = await readRawConfig();
    if (raw.gateway && typeof raw.gateway.token === "string" && raw.gateway.token) {
      config.gateway.token = raw.gateway.token;
      return config.gateway.token;
    }
    const token = crypto.randomBytes(24).toString("hex");
    raw.gateway = { ...(raw.gateway || {}), token };
    await writeRawConfig(raw);
    config.gateway.token = token;
    return token;
  };
  await ensureToken();
  const authRequired = () => {
    if (!config.gateway.token) return false;
    if (config.gateway.requireAuthForLocal === true) return true;
    if (config.gateway.requireAuthForLocal === false) {
      // Default: require auth unless this is a localhost dev server.
      return host !== "127.0.0.1" && host !== "localhost" && host !== "::1";
    }
    return true;
  };
  const tokenMatches = (candidate) => {
    const expected = String(config.gateway.token || "");
    if (!expected || typeof candidate !== "string") return false;
    const a = Buffer.from(candidate);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const isAuthorized = (req) => {
    if (!authRequired()) return true;
    const header = req.headers.authorization;
    if (typeof header === "string" && header.toLowerCase().startsWith("bearer ")) {
      if (tokenMatches(header.slice(7).trim())) return true;
    }
    const cookie = req.headers.cookie;
    if (typeof cookie === "string") {
      for (const part of cookie.split(";")) {
        const [name, ...rest] = part.trim().split("=");
        if (name === "nc_token" && tokenMatches(decodeURIComponent(rest.join("=")))) return true;
      }
    }
    return false;
  };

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

  const pendingApprovals = new Map();
  const auditFile = path.join(paths.stateDir, "audit.jsonl");
  const appendAudit = async (entry) => {
    try {
      await fs.mkdir(paths.stateDir, { recursive: true });
      await fs.appendFile(auditFile, `${JSON.stringify({ time: new Date(now()).toISOString(), ...entry })}\n`, "utf8");
    } catch {
      // Audit failures never block the action.
    }
  };
  const requestApproval = (tool, summary, args) => {
    if (config.gateway.approveAll === true) return Promise.resolve({ approved: true, bypassed: true });
    if (Array.isArray(config.gateway.alwaysAllow) && config.gateway.alwaysAllow.includes(tool)) {
      return Promise.resolve({ approved: true, bypassed: true });
    }
    const id = crypto.randomUUID();
    const timeoutMs = Number(config.gateway.approvalTimeoutMs ?? 30000);
    return new Promise((resolve) => {
      const entry = { id, tool, summary, argsSummary: shortArgs(args), createdAt: now(), status: "pending", resolve };
      const timer = setTimeout(() => {
        if (pendingApprovals.has(id)) {
          pendingApprovals.delete(id);
          entry.status = "timeout";
          appendAudit({ tool, argsSummary: entry.argsSummary, status: "timeout", approved: false });
          resolve({ approved: false, timeout: true });
        }
      }, timeoutMs);
      entry.timer = timer;
      pendingApprovals.set(id, entry);
    });
  };
  const resolveApproval = (id, decision) => {
    const entry = pendingApprovals.get(id);
    if (!entry) return false;
    clearTimeout(entry.timer);
    pendingApprovals.delete(id);
    const tool = entry.tool;
    let approved = false;
    const normalized = String(decision || "").toLowerCase();
    if (["deny", "denied", "reject"].includes(normalized)) {
      approved = false;
    } else if (["always", "always-allow", "always_allow"].includes(normalized)) {
      approved = true;
      if (!config.gateway.alwaysAllow.includes(tool)) {
        config.gateway.alwaysAllow = [...config.gateway.alwaysAllow, tool];
        persistGatewayPatch({ alwaysAllow: config.gateway.alwaysAllow }).catch(() => {});
      }
    } else if (["all", "approve-all", "approve_all", "all-approve"].includes(normalized)) {
      approved = true;
      config.gateway.approveAll = true;
      persistGatewayPatch({ approveAll: true }).catch(() => {});
    } else {
      approved = true;
    }
    entry.status = approved ? "approved" : "denied";
    appendAudit({ tool, argsSummary: entry.argsSummary, status: entry.status, approved });
    entry.resolve({ approved, decision: normalized });
    return true;
  };
  const persistGatewayPatch = async (patch) => {
    const raw = await readRawConfig();
    raw.gateway = { ...(raw.gateway || {}), ...patch };
    await writeRawConfig(raw);
    config.gateway = { ...config.gateway, ...patch };
  };

  const marketplaceCacheFile = path.join(paths.stateDir, "plugin-marketplace-cache.json");
  const marketplaceExtraFile = path.join(paths.stateDir, "plugin-marketplaces.json");
  const MARKETPLACE_TTL = 30 * 60 * 1000;
  const CLAWHUB_URL = "https://clawhub.ai/v1/feeds/plugins";
  let marketplaceCache = /** @type {any} */ ({ time: 0, catalogs: [] });
  async function readMarketplaceExtra() {
    try { const parsed = JSON.parse(await fs.readFile(marketplaceExtraFile, "utf8")); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
  }
  async function writeMarketplaceExtra(urls) {
    await fs.mkdir(paths.stateDir, { recursive: true });
    await fs.writeFile(marketplaceExtraFile, JSON.stringify(urls, null, 2), "utf8");
  }
  function deriveRepoFromUrl(url) {
    const m = String(url || "").match(/(?:github\.com|raw\.githubusercontent\.com)\/([^/]+\/[^/]+)/);
    return m ? m[1].replace(/\.git$/, "") : "";
  }
  function normalizeClaudeEntries(entries, sourceName) {
    const out = [];
    for (const e of entries || []) {
      if (!e || typeof e !== "object") continue;
      const src = e.source && typeof e.source === "object" ? e.source : (typeof e.source === "string" ? { url: e.source } : {});
      const repo = deriveRepoFromUrl(src.url || src.repo || "");
      out.push({
        name: String(e.name || ""),
        description: String(e.description || e.shortDescription || ""),
        author: (e.author && (e.author.name || e.author)) || "",
        category: String(e.category || ""),
        sourceType: sourceName,
        sourceBadge: sourceName,
        compatible: true,
        installSource: src.source === "url" ? { type: "url", url: src.url } : { type: "git-subdir", url: src.url || (repo ? `https://github.com/${repo}.git` : ""), path: src.path || "", repo },
      });
    }
    return out;
  }
  function normalizeCodexEntries(entries, sourceName, defaultRepo) {
    const out = [];
    for (const e of entries || []) {
      if (!e || typeof e !== "object") continue;
      const src = e.source && typeof e.source === "object" ? e.source : {};
      const iface = e.interface && typeof e.interface === "object" ? e.interface : {};
      const repo = deriveRepoFromUrl(src.url || "") || defaultRepo;
      const pathValue = src.path || "";
      out.push({
        name: String(e.name || ""),
        description: String(iface.shortDescription || iface.longDescription || e.description || ""),
        author: "OpenAI",
        category: String(e.category || ""),
        sourceType: sourceName,
        sourceBadge: sourceName,
        compatible: true,
        installSource: { type: "git-subdir", url: src.url || `https://github.com/${repo}.git`, path: pathValue, repo },
      });
    }
    return out;
  }
  async function fetchCatalog(url, kind) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const entries = Array.isArray(json?.plugins) ? json.plugins : (Array.isArray(json) ? json : []);
      const defaultRepo = deriveRepoFromUrl(url) || "openai/plugins";
      const normalized = kind === "claude" ? normalizeClaudeEntries(entries, kind) : normalizeCodexEntries(entries, kind, defaultRepo);
      return { entries: normalized, error: null };
    } catch (error) {
      return { entries: [], error: String(error) };
    }
  }
  async function loadMarketplaceCatalogs(extraUrls = []) {
    const nowMs = now();
    if (marketplaceCache.catalogs.length && nowMs - marketplaceCache.time < MARKETPLACE_TTL && extraUrls.length === 0) {
      return marketplaceCache;
    }
    // disk cache
    try {
      const disk = JSON.parse(await fs.readFile(marketplaceCacheFile, "utf8"));
      if (disk && nowMs - disk.time < MARKETPLACE_TTL && extraUrls.length === 0) {
        marketplaceCache = disk;
        return disk;
      }
    } catch {}

    /** @type {any[]} */
    const catalogs = [];
    const urls = [
      { url: "https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/.claude-plugin/marketplace.json", kind: "claude", label: "Anthropic" },
      { url: "https://raw.githubusercontent.com/openai/plugins/main/.agents/plugins/marketplace.json", kind: "codex", label: "OpenAI" },
      { url: "https://raw.githubusercontent.com/openai/community-plugins/main/.agents/plugins/marketplace.json", kind: "codex", label: "openai/community-plugins" },
    ];
    for (const e of extraUrls) {
      urls.push({ url: e, kind: e.includes("marketplace.json") ? (e.includes(".claude-plugin") ? "claude" : "codex") : "claude", label: "Custom" });
    }
    const results = await Promise.allSettled(urls.map((u) => fetchCatalog(u.url, u.kind).then((r) => ({ ...r, label: u.label, url: u.url }))));
    for (const r of results) {
      if (r.status !== "fulfilled") continue;
      const catalog = /** @type {any} */ (r.value);
      const entries = Array.isArray(catalog) ? catalog : (catalog.entries || []);
      // @ts-ignore
      catalogs.push({ label: catalog.label, url: catalog.url, entries, error: catalog.error });
    }
    // ClawHub public plugin feed (only when reachable)
    try {
      const res = await fetch(CLAWHUB_URL);
      if (res.ok) {
        const json = await res.json();
        const rawEntries = Array.isArray(json?.entries) ? json.entries : [];
        const clawEntries = [];
        for (const e of rawEntries) {
          if (!e || typeof e !== "object") continue;
          clawEntries.push({
            name: String(e.id || e.title || ""),
            description: [e.title, e.description].filter(Boolean).join(" "),
            author: (e.publisher && e.publisher.id) || "",
            category: Array.isArray(e.categories) ? e.categories.join(", ") : "",
            sourceType: "clawhub",
            sourceBadge: "ClawHub",
            compatible: false,
            installSource: null,
          });
        }
        if (clawEntries.length) catalogs.push({ label: "ClawHub", url: CLAWHUB_URL, entries: clawEntries, error: null });
      }
    } catch {}
    marketplaceCache = { time: nowMs, catalogs };
    try { await fs.mkdir(paths.stateDir, { recursive: true }); await fs.writeFile(marketplaceCacheFile, JSON.stringify(marketplaceCache), "utf8"); } catch {}
    return marketplaceCache;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      const url = new URL(req.url ?? "/", "http://localhost");
      const pathname = url.pathname;
      if (pathname.startsWith("/api/") && pathname !== "/api/auth/login") {
        if (!isAuthorized(req)) {
          sendJson(res, 401, { error: "unauthorized" });
          return;
        }
      }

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
        let body = /** @type {any} */ ({});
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
        let body = /** @type {any} */ ({});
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
        const approval = await requestApproval("desktop click", `click at (${Math.trunc(x)}, ${Math.trunc(y)})`, { x, y });
        if (!approval.approved) {
          await appendAudit({ tool: "desktop click", argsSummary: shortArgs({ x, y }), status: approval.timeout ? "timeout" : "denied", approved: false });
          sendJson(res, 403, { error: "approval denied" });
          return;
        }
        try {
          await runMouseAction({
            params: { action: "click", x: Math.trunc(x), y: Math.trunc(y) },
            env,
            platform: process.platform,
          });
          await appendAudit({ tool: "desktop click", argsSummary: shortArgs({ x, y }), status: "ok", approved: true });
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      const screenMovePaths = new Set(["/api/screen/move", "/api/move"]);
      if (method === "POST" && screenMovePaths.has(pathname)) {
        let body = /** @type {any} */ ({});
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
        const approval = await requestApproval("desktop move", `move to (${Math.trunc(x)}, ${Math.trunc(y)})`, { x, y });
        if (!approval.approved) { await appendAudit({ tool: "desktop move", argsSummary: shortArgs({ x, y }), status: approval.timeout ? "timeout" : "denied", approved: false }); sendJson(res, 403, { error: "approval denied" }); return; }
        try {
          await runMouseAction({ params: { action: "move", x: Math.trunc(x), y: Math.trunc(y) }, env, platform: process.platform });
          await appendAudit({ tool: "desktop move", argsSummary: shortArgs({ x, y }), status: "ok", approved: true });
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      const screenDragPaths = new Set(["/api/screen/drag", "/api/drag"]);
      if (method === "POST" && screenDragPaths.has(pathname)) {
        let body = /** @type {any} */ ({});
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
        const approval = await requestApproval("desktop drag", `drag from (${Math.trunc(fromX)}, ${Math.trunc(fromY)}) to (${Math.trunc(toX)}, ${Math.trunc(toY)})`, { fromX, fromY, toX, toY });
        if (!approval.approved) { await appendAudit({ tool: "desktop drag", argsSummary: shortArgs({ fromX, fromY, toX, toY }), status: approval.timeout ? "timeout" : "denied", approved: false }); sendJson(res, 403, { error: "approval denied" }); return; }
        try {
          await runMouseAction({ params: { action: "drag", from: { x: Math.trunc(fromX), y: Math.trunc(fromY) }, to: { x: Math.trunc(toX), y: Math.trunc(toY) } }, env, platform: process.platform });
          await appendAudit({ tool: "desktop drag", argsSummary: shortArgs({ fromX, fromY, toX, toY }), status: "ok", approved: true });
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      const screenDoubleClickPaths = new Set(["/api/screen/double-click", "/api/double-click"]);
      if (method === "POST" && screenDoubleClickPaths.has(pathname)) {
        let body = /** @type {any} */ ({});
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
        const approval = await requestApproval("desktop double_click", `double click at (${Math.trunc(x)}, ${Math.trunc(y)})`, { x, y });
        if (!approval.approved) { await appendAudit({ tool: "desktop double_click", argsSummary: shortArgs({ x, y }), status: approval.timeout ? "timeout" : "denied", approved: false }); sendJson(res, 403, { error: "approval denied" }); return; }
        try {
          await runMouseAction({ params: { action: "double_click", x: Math.trunc(x), y: Math.trunc(y) }, env, platform: process.platform });
          await appendAudit({ tool: "desktop double_click", argsSummary: shortArgs({ x, y }), status: "ok", approved: true });
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (method === "POST" && screenTypePaths.has(pathname)) {
        let body = /** @type {any} */ ({});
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
        const approval = await requestApproval("desktop type", `type: ${text.slice(0, 80)}`, { text });
        if (!approval.approved) { await appendAudit({ tool: "desktop type", argsSummary: shortArgs({ text }), status: approval.timeout ? "timeout" : "denied", approved: false }); sendJson(res, 403, { error: "approval denied" }); return; }
        try {
          await runKeyboardAction({
            params: { action: "type", text },
            env,
            platform: process.platform,
          });
          await appendAudit({ tool: "desktop type", argsSummary: shortArgs({ text }), status: "ok", approved: true });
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
        let body = /** @type {any} */ ({});
        try {
          const raw = await readRequestBody(req);
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        const summary = body?.url ? `install plugin from ${body.url}` : `install plugin from ${body?.path || ""}`;
        const approval = await requestApproval("plugin install", summary, body || {});
        if (!approval.approved) {
          await appendAudit({ tool: "plugin install", argsSummary: shortArgs(body || {}), status: approval.timeout ? "timeout" : "denied", approved: false });
          sendJson(res, 403, { error: "approval denied" });
          return;
        }
        try {
          const plugin = body?.url
            ? await plugins.installFromGit(String(body.url))
            : await plugins.installFromPath(String(body?.path || ""));
          await appendAudit({ tool: "plugin install", argsSummary: shortArgs(body || {}), status: "ok", approved: true });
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
        let body = /** @type {any} */ ({});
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
      if (method === "POST" && pathname === "/api/skills/pack") {
        let body = /** @type {any} */ ({});
        try {
          const raw = await readRequestBody(req);
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        try {
          const info = await skills.listPackSkills(body?.source ?? body);
          // drop temp root before returning
          sendJson(res, 200, { repo: info.repo, skills: info.skills });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (method === "POST" && pathname === "/api/skills/pack/install") {
        let body = /** @type {any} */ ({});
        try {
          const raw = await readRequestBody(req);
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          sendJson(res, 400, { error: "invalid JSON body" });
          return;
        }
        try {
          const installed = await skills.installPack(body?.source ?? body, body?.selected);
          sendJson(res, 200, { ok: true, skills: installed.map((s) => skills.list().find((x) => x.name === s.name)) });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (method === "POST" && pathname === "/api/skills/create") {
        let body = /** @type {any} */ ({});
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
        let body = /** @type {any} */ ({});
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

      // auth
      if (method === "POST" && pathname === "/api/auth/login") {
        let body = /** @type {any} */ ({});
        try { const raw = await readRequestBody(req); body = raw.trim() ? JSON.parse(raw) : {}; } catch { sendJson(res, 400, { error: "invalid JSON body" }); return; }
        const candidate = String(body?.token ?? body?.password ?? "");
        if (!tokenMatches(candidate)) { sendJson(res, 401, { error: "invalid token" }); return; }
        res.setHeader("Set-Cookie", `nc_token=${encodeURIComponent(candidate)}; Path=/; HttpOnly; SameSite=Strict`);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (method === "GET" && pathname === "/api/auth/status") {
        sendJson(res, 200, { authenticated: isAuthorized(req), authRequired: authRequired() });
        return;
      }
      if (method === "GET" && pathname === "/api/config") {
        sendJson(res, 200, { config: redactConfig(config), token: config.gateway.token });
        return;
      }
      if (method === "POST" && pathname === "/api/config") {
        let body = /** @type {any} */ ({});
        try { const raw = await readRequestBody(req); body = raw.trim() ? JSON.parse(raw) : {}; } catch { sendJson(res, 400, { error: "invalid JSON body" }); return; }
        const patch = {};
        if (body && typeof body === "object") {
          if (typeof body.requireAuthForLocal === "boolean") patch.requireAuthForLocal = body.requireAuthForLocal;
          if (typeof body.approveAll === "boolean") patch.approveAll = body.approveAll;
          if (Array.isArray(body.alwaysAllow)) patch.alwaysAllow = body.alwaysAllow.map(String);
          if (typeof body.approvalTimeoutMs === "number") patch.approvalTimeoutMs = body.approvalTimeoutMs;
          const gwBody = body && typeof body === "object" && "gateway" in body ? body.gateway : undefined;
          if (gwBody && typeof gwBody === "object") {
            if (typeof gwBody.requireAuthForLocal === "boolean") patch.requireAuthForLocal = gwBody.requireAuthForLocal;
            if (typeof gwBody.approveAll === "boolean") patch.approveAll = gwBody.approveAll;
            if (Array.isArray(gwBody.alwaysAllow)) patch.alwaysAllow = gwBody.alwaysAllow.map(String);
            if (typeof gwBody.approvalTimeoutMs === "number") patch.approvalTimeoutMs = gwBody.approvalTimeoutMs;
          }
        }
        await persistGatewayPatch(patch);
        sendJson(res, 200, { ok: true, config: redactConfig(config) });
        return;
      }
      if (method === "POST" && pathname === "/api/gateway/token/regenerate") {
        const token = crypto.randomBytes(24).toString("hex");
        await persistGatewayPatch({ token });
        sendJson(res, 200, { token });
        return;
      }
      // approvals
      if (method === "GET" && (pathname === "/api/approvals" || pathname === "/api/approvals/pending")) {
        sendJson(res, 200, { approvals: Array.from(pendingApprovals.values()).map((e) => ({ id: e.id, tool: e.tool, summary: e.summary, argsSummary: e.argsSummary, createdAt: e.createdAt })) });
        return;
      }
      const approvalMatch = pathname.match(/^\/api\/approvals\/([^/]+)$/);
      if (method === "POST" && approvalMatch) {
        let body = /** @type {any} */ ({});
        try { const raw = await readRequestBody(req); body = raw.trim() ? JSON.parse(raw) : {}; } catch { sendJson(res, 400, { error: "invalid JSON body" }); return; }
        const id = decodeURIComponent(approvalMatch[1]);
        const decision = body?.decision ?? body?.action ?? body?.choice ?? "allow";
        const ok = resolveApproval(id, decision);
        if (!ok) { sendJson(res, 404, { error: "approval not found" }); return; }
        sendJson(res, 200, { ok: true });
        return;
      }
      const approvalActionMatch = pathname.match(/^\/api\/approvals\/([^/]+)\/(allow|allow-once|allow_once|always|always-allow|always_allow|all|approve-all|approve_all|deny)$/);
      if (method === "POST" && approvalActionMatch) {
        const id = decodeURIComponent(approvalActionMatch[1]);
        const action = approvalActionMatch[2];
        const ok = resolveApproval(id, action);
        if (!ok) { sendJson(res, 404, { error: "approval not found" }); return; }
        sendJson(res, 200, { ok: true });
        return;
      }
      // plugin marketplace
      if (method === "GET" && pathname === "/api/plugins/marketplace") {
        const extra = await readMarketplaceExtra();
        const cache = await loadMarketplaceCatalogs(extra);
        const q = String(url.searchParams.get("q") || "").toLowerCase();
        const category = url.searchParams.get("category") || "";
        const source = url.searchParams.get("source") || "";
        const supportedOnly = url.searchParams.get("supported") === "1" || url.searchParams.get("supported") === "true";
        const allEntries = [];
        for (const catalog of cache.catalogs || []) {
          for (const entry of catalog.entries || []) {
            if (q && !`${entry.name} ${entry.description}`.toLowerCase().includes(q)) continue;
            if (category && entry.category !== category) continue;
            if (source && entry.sourceType !== source) continue;
            if (supportedOnly && !entry.compatible) continue;
            allEntries.push(entry);
          }
        }
        sendJson(res, 200, { catalogs: cache.catalogs, entries: allEntries });
        return;
      }
      if (method === "POST" && pathname === "/api/plugins/marketplace/add") {
        let body = /** @type {any} */ ({});
        try { const raw = await readRequestBody(req); body = raw.trim() ? JSON.parse(raw) : {}; } catch { sendJson(res, 400, { error: "invalid JSON body" }); return; }
        const urlValue = String(body?.url || "").trim();
        if (!urlValue) { sendJson(res, 400, { error: "url is required" }); return; }
        const extra = await readMarketplaceExtra();
        if (!extra.includes(urlValue)) { extra.push(urlValue); await writeMarketplaceExtra(extra); }
        marketplaceCache = { time: 0, catalogs: [] };
        sendJson(res, 200, { ok: true });
        return;
      }
      if (method === "POST" && pathname === "/api/plugins/marketplace/install") {
        let body = /** @type {any} */ ({});
        try { const raw = await readRequestBody(req); body = raw.trim() ? JSON.parse(raw) : {}; } catch { sendJson(res, 400, { error: "invalid JSON body" }); return; }
        const source = body?.source || body || {};
        // approval
        const approval = await requestApproval("plugin install", `install plugin ${source.name || ""}`, source);
        if (!approval.approved) { sendJson(res, 403, { error: "approval denied" }); return; }
        const repo = source.repo || deriveRepoFromUrl(source.url);
        const subpath = source.path || "";
        if (!repo) { sendJson(res, 400, { error: "repo is required" }); return; }
        const temp = await fs.mkdtemp(path.join(paths.stateDir, "nc-plugin-mp-"));
        try {
          // download tarball
          const refs = ["main", "master"];
          let root = "";
          let downloaded = false;
          for (const ref of refs) {
            const url = `https://github.com/${repo}/archive/refs/heads/${ref}.tar.gz`;
            try {
              const res = await fetch(url);
              if (!res.ok) continue;
              const buffer = Buffer.from(await res.arrayBuffer());
              const tarball = path.join(temp, "repo.tar.gz");
              await fs.writeFile(tarball, buffer);
              await execFileAsync("tar", ["-xzf", tarball, "-C", temp]);
              const entries = await fs.readdir(temp, { withFileTypes: true });
              const extracted = entries.find((e) => e.isDirectory());
              if (extracted) { root = path.join(temp, extracted.name); downloaded = true; break; }
            } catch {}
          }
          if (!downloaded) throw new Error("failed to download plugin");
          const pluginPath = subpath ? path.join(root, subpath) : root;
          await fs.access(pluginPath);
          const plugin = await plugins.installFromPath(pluginPath);
          // default disabled
          await plugins.disable(plugin.id).catch(() => {});
          sendJson(res, 200, { ok: true, plugin: plugins.list().find((p) => p.id === plugin.id) });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        } finally {
          await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
        }
        return;
      }

      // audit
      if (method === "GET" && pathname === "/api/audit") {
        let entries = [];
        try {
          const text = await fs.readFile(auditFile, "utf8");
          entries = text.trim().split(/\n/).filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
        } catch {
          entries = [];
        }
        const toolFilter = url.searchParams.get("tool");
        const dateFilter = url.searchParams.get("date");
        if (toolFilter) entries = entries.filter((e) => e.tool === toolFilter);
        if (dateFilter) entries = entries.filter((e) => String(e.time || "").startsWith(dateFilter));
        sendJson(res, 200, { entries });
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
