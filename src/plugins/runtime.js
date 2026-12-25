import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { validateManifest, compatibilityCheck, loadPluginModule, detectPluginFormat, scanOpenClawFeatures } from "./loader.js";

const execFileAsync = promisify(execFile);

const SUPPORTED_PERMISSIONS = new Set(["tools", "net", "fs"]);

function defaultManifest(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    version: overrides.version || "0.0.0",
    apiVersion: "nightclaw-1",
    kind: overrides.kind || "plugin",
    entry: overrides.entry || "index.js",
    permissions: overrides.permissions || { tools: [], net: false, fs: false },
    engines: overrides.engines || {},
  };
}

function sanitizeId(value) {
  const cleaned = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || `plugin-${Date.now()}`;
}

function parseFrontmatter(text) {
  const match = String(text || "").match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?/);
  if (!match) return { meta: {}, body: String(text || "") };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) {
      let value = kv[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      meta[kv[1]] = value;
    }
  }
  return { meta, body: String(text || "").slice(match[0].length) };
}

async function readDirEntries(dir) {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function readTextIfExists(filePath) {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function readJsonIfExists(filePath) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch {
    return null;
  }
}

function safeResolve(base, relative) {
  const resolved = path.resolve(base, relative);
  const rel = path.relative(base, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`path is outside the plugin folder: ${relative}`);
  }
  return resolved;
}

async function collectClaudeLike(dir) {
  const skills = [];
  const commands = [];
  const agents = [];
  const hooks = {};
  let mcpServers = {};

  const skillsDir = path.join(dir, "skills");
  for (const entry of await readDirEntries(skillsDir)) {
    if (!entry.isDirectory()) continue;
    const skillFile = path.join(skillsDir, entry.name, "SKILL.md");
    const text = await readTextIfExists(skillFile);
    if (text === null) continue;
    const { meta } = parseFrontmatter(text);
    skills.push({
      name: meta.name || entry.name,
      description: meta.description || "",
      content: text,
      path: path.relative(dir, skillFile),
    });
  }

  const commandsDir = path.join(dir, "commands");
  for (const entry of await readDirEntries(commandsDir)) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const filePath = path.join(commandsDir, entry.name);
    const text = await readTextIfExists(filePath);
    if (text === null) continue;
    const { meta } = parseFrontmatter(text);
    commands.push({
      name: meta.name || entry.name.replace(/\.md$/i, ""),
      description: meta.description || "",
      content: text,
      path: path.relative(dir, filePath),
    });
  }

  const agentsDir = path.join(dir, "agents");
  for (const entry of await readDirEntries(agentsDir)) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const filePath = path.join(agentsDir, entry.name);
    const text = await readTextIfExists(filePath);
    if (text === null) continue;
    const { meta } = parseFrontmatter(text);
    agents.push({
      name: meta.name || entry.name.replace(/\.md$/i, ""),
      description: meta.description || "",
      content: text,
      path: path.relative(dir, filePath),
    });
  }

  const hooksFile = path.join(dir, "hooks", "hooks.json");
  const hooksJson = await readJsonIfExists(hooksFile);
  if (hooksJson && typeof hooksJson === "object") {
    const source = hooksJson.hooks && typeof hooksJson.hooks === "object" ? hooksJson.hooks : hooksJson;
    for (const [event, entries] of Object.entries(source)) {
      if (!Array.isArray(entries)) continue;
      const normalized = [];
      for (const entry of entries) {
        if (!entry || typeof entry !== "object") continue;
        const nested = Array.isArray(entry.hooks) ? entry.hooks : [entry];
        for (const hook of nested) {
          if (!hook || typeof hook !== "object") continue;
          if (hook.type && hook.type !== "command") continue;
          if (typeof hook.command !== "string" || !hook.command.trim()) continue;
          normalized.push({
            event,
            matcher: typeof entry.matcher === "string" ? entry.matcher : typeof hook.matcher === "string" ? hook.matcher : "",
            command: hook.command,
            timeout: Number(hook.timeout ?? entry.timeout ?? 30000),
          });
        }
      }
      if (normalized.length > 0) hooks[event] = (hooks[event] || []).concat(normalized);
    }
  }

  const mcpFile = path.join(dir, ".mcp.json");
  const mcpJson = await readJsonIfExists(mcpFile);
  if (mcpJson && typeof mcpJson === "object") {
    const servers = mcpJson.mcpServers && typeof mcpJson.mcpServers === "object" ? mcpJson.mcpServers : mcpJson;
    if (servers && typeof servers === "object" && !Array.isArray(servers)) {
      mcpServers = servers;
    }
  }

  return { skills, commands, agents, hooks, mcpServers };
}

class McpStdioClient {
  constructor(command, args, env, cwd) {
    this.pending = new Map();
    this.nextId = 1;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.proc = spawn(command, args || [], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.unref();
    /** @type {any} */ (this.proc.stdout).unref();
    /** @type {any} */ (this.proc.stderr).unref();
    /** @type {any} */ (this.proc.stdin).unref();
    this.proc.stdout.on("data", (chunk) => this.onData(chunk));
    this.proc.on("exit", () => {
      this.closed = true;
      for (const { reject } of this.pending.values()) {
        reject(new Error("MCP server exited"));
      }
      this.pending.clear();
    });
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))]);
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd >= 0) {
        const header = this.buffer.slice(0, headerEnd).toString("utf8");
        const match = header.match(/Content-Length:\s*(\d+)/i);
        if (match) {
          const length = Number(match[1]);
          const bodyStart = headerEnd + 4;
          if (this.buffer.length >= bodyStart + length) {
            const body = this.buffer.slice(bodyStart, bodyStart + length).toString("utf8");
            this.buffer = this.buffer.slice(bodyStart + length);
            this.handleMessage(body);
            continue;
          }
          return;
        }
      }
      const newline = this.buffer.indexOf("\n");
      if (newline >= 0) {
        const line = this.buffer.slice(0, newline).toString("utf8").trim();
        this.buffer = this.buffer.slice(newline + 1);
        if (line) this.handleMessage(line);
        continue;
      }
      return;
    }
  }

  handleMessage(body) {
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      return;
    }
    if (message && message.id !== undefined && this.pending.has(message.id)) {
      const { resolve, reject } = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message || JSON.stringify(message.error)));
      else resolve(message.result);
    }
  }

  write(message) {
    const body = JSON.stringify(message);
    const frame = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
    this.proc.stdin.write(frame);
  }

  request(method, params = {}) {
    if (this.closed) return Promise.reject(new Error("MCP server is closed"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timed out: ${method}`));
      }, 20000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  async initialize() {
    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "NightClaw", version: "1.0.0" },
    });
    this.write({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
  }

  async listTools() {
    const result = await this.request("tools/list", {});
    return Array.isArray(result?.tools) ? result.tools : [];
  }

  async callTool(name, args) {
    return this.request("tools/call", { name, arguments: args || {} });
  }

  close() {
    try {
      this.proc.stdin.end();
    } catch {}
    try {
      this.proc.kill("SIGTERM");
    } catch {}
  }
}

async function createMcpTool(plugin, serverName, serverConfig, pluginDir, env) {
  const tools = [];
  let client = null;
  if (serverConfig && typeof serverConfig.url === "string" && serverConfig.url.trim()) {
    client = {
      closed: false,
      async initialize() {},
      async listTools() {
        const response = await fetch(serverConfig.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
        });
        const json = await response.json();
        return Array.isArray(json?.result?.tools) ? json.result.tools : [];
      },
      async callTool(name, args) {
        const response = await fetch(serverConfig.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args || {} } }),
        });
        return response.json().then((json) => json?.result);
      },
      close() {},
    };
  } else if (typeof serverConfig?.command === "string" && serverConfig.command.trim()) {
    const mergedEnv = { ...process.env, ...(serverConfig.env || {}) };
    if (env) Object.assign(mergedEnv, env);
    client = new McpStdioClient(serverConfig.command, serverConfig.args || [], mergedEnv, pluginDir);
    await client.initialize();
  } else {
    throw new Error(`MCP server ${serverName} has no command or url`);
  }

  const mcpTools = await client.listTools();
  for (const tool of mcpTools) {
    if (!tool || typeof tool.name !== "string") continue;
    const wrapped = async (input) => {
      if (!plugin.enabled) throw new Error(`${plugin.id} is disabled`);
      const result = await client.callTool(tool.name, input || {});
      return result;
    };
    tools.push({
      name: tool.name,
      description: String(tool.description || ""),
      inputSchema: tool.inputSchema || tool.input_schema || {},
      needsNet: Boolean(serverConfig.url),
      needsFs: false,
      handler: wrapped,
      serverName,
    });
  }
  return { client, tools };
}

function makeApi(plugin, recordCrashFn) {
  const tools = new Map();
  const commands = new Map();
  const hooks = { onTurnStart: /** @type {any[]} */ ([]), onMessage: /** @type {any[]} */ ([]), onToolCall: /** @type {any[]} */ ([]), onTurnEnd: /** @type {any[]} */ ([]) };
  const logger = { info: () => {}, warn: () => {}, error: () => {} };
  const api = {
    pluginId: plugin.manifest.id,
    logger,
    registerTool(def) {
      if (!def || typeof def.name !== "string") throw new Error("tool name is required");
      const needsNet = Boolean(def.net || (Array.isArray(def.requires) && def.requires.includes("net")));
      const needsFs = Boolean(def.fs || (Array.isArray(def.requires) && def.requires.includes("fs")));
      const tool = {
        name: def.name,
        description: String(def.description || ""),
        inputSchema: def.inputSchema || {},
        needsNet,
        needsFs,
        handler: typeof def.handler === "function" ? def.handler : async () => null,
      };
      const wrapped = async (input) => {
        if (!plugin.enabled) throw new Error(`${plugin.id} is disabled`);
        if (tool.needsNet && !plugin.manifest.permissions?.net) throw new Error(`${plugin.id} does not have net permission`);
        if (tool.needsFs && !plugin.manifest.permissions?.fs) throw new Error(`${plugin.id} does not have fs permission`);
        try {
          return await tool.handler(input);
        } catch (error) {
          recordCrashFn(plugin, error instanceof Error ? error : new Error(String(error)));
          throw error;
        }
      };
      tools.set(tool.name, { ...tool, handler: wrapped });
      plugin.instance.tools.set(tool.name, { ...tool, handler: wrapped });
    },
    registerCommand(def) {
      if (!def || typeof def.name !== "string") throw new Error("command name is required");
      const command = { name: def.name, description: String(def.description || ""), handler: typeof def.handler === "function" ? def.handler : async () => null };
      commands.set(command.name, command);
      plugin.instance.commands.set(command.name, command);
    },
    onTurnStart(cb) { if (typeof cb === "function") hooks.onTurnStart.push(cb); },
    onMessage(cb) { if (typeof cb === "function") hooks.onMessage.push(cb); },
    onToolCall(cb) { if (typeof cb === "function") hooks.onToolCall.push(cb); },
          onTurnEnd(cb) { if (typeof cb === "function") hooks.onTurnEnd.push(cb); },
      registerHook(event, cb) {
        if (typeof cb !== "function") throw new Error("hook callback is required");
        const name = String(event || "").toLowerCase();
        if (name.includes("tool")) hooks.onToolCall.push(cb);
        else if (name.includes("message")) hooks.onMessage.push(cb);
        else if (name.includes("end")) hooks.onTurnEnd.push(cb);
        else hooks.onTurnStart.push(cb);
      },
  };
  plugin.instance = { tools, commands, hooks };
  return api;
}

export function createPluginManager(options) {
  const pluginsDir = options.pluginsDir;
  const env = options.env || process.env;
  const now = options.now || Date.now;
  const plugins = new Map();

  const stateFile = path.join(pluginsDir, ".state.json");

  async function readState() {
    try {
      return JSON.parse(await fs.readFile(stateFile, "utf8"));
    } catch {
      return {};
    }
  }

  async function writeState() {
    const data = {};
    for (const [id, plugin] of plugins) {
      data[id] = { enabled: plugin.enabled, crashCount: plugin.crashCount };
    }
    await fs.mkdir(pluginsDir, { recursive: true });
    await fs.writeFile(stateFile, JSON.stringify(data, null, 2), "utf8");
  }

  function recordCrash(plugin, error) {
    plugin.crashCount += 1;
    if (plugin.crashCount >= 3) {
      plugin.enabled = false;
      plugin.status = "failed";
      plugin.reason = error instanceof Error ? error.message : String(error);
      plugin.instance = null;
    }
    writeState().catch(() => {});
  }

  async function closeMcp(plugin) {
    if (Array.isArray(plugin.mcpClients)) {
      for (const client of plugin.mcpClients) {
        try { client.close(); } catch {}
      }
    }
    plugin.mcpClients = [];
  }

  async function normalizePluginFolder(sourcePath) {
    const format = await detectPluginFormat(sourcePath);
    if (!format) {
      return { ok: false, reason: "unknown plugin format", format: null, manifest: null, data: null };
    }

    if (format === "nightclaw") {
      let manifest;
      try {
        manifest = JSON.parse(await fs.readFile(path.join(sourcePath, "nightclaw-plugin.json"), "utf8"));
      } catch {
        return { ok: false, reason: "nightclaw-plugin.json not found", format, manifest: null, data: null };
      }
      const validation = validateManifest(manifest, sourcePath);
      if (!validation.ok) {
        return { ok: false, reason: validation.reason, format, manifest: validation.manifest, data: null };
      }
      manifest = validation.manifest;
      let entryPath;
      try {
        entryPath = path.resolve(sourcePath, manifest.entry);
        await fs.access(entryPath);
      } catch {
        return { ok: false, reason: "missing entry", format, manifest, data: null };
      }
      return { ok: true, reason: "", format, manifest, data: null };
    }

    if (format === "openclaw") {
      let rawManifest = await readJsonIfExists(path.join(sourcePath, "openclaw.plugin.json"));
      if (!rawManifest) {
        const pkg = await readJsonIfExists(path.join(sourcePath, "package.json"));
        if (pkg && typeof pkg === "object" && pkg.openclaw) {
          rawManifest = { ...(pkg.openclaw || {}), name: pkg.name, version: pkg.version, main: pkg.main || pkg.module };
        }
      }
      if (!rawManifest) {
        const nc = await readJsonIfExists(path.join(sourcePath, "nightclaw-plugin.json"));
        if (nc && typeof nc === "object" && nc.engines && nc.engines.openclaw) {
          rawManifest = nc;
        }
      }
      if (!rawManifest || typeof rawManifest !== "object" || Array.isArray(rawManifest)) {
        return { ok: false, reason: "openclaw manifest not found", format, manifest: null, data: null };
      }

      let manifest;
      if (rawManifest.apiVersion === "nightclaw-1") {
        const validation = validateManifest(rawManifest, sourcePath);
        if (!validation.ok) return { ok: false, reason: validation.reason, format, manifest: validation.manifest, data: null };
        manifest = validation.manifest;
      } else {
        const id = sanitizeId(rawManifest.id || rawManifest.name || path.basename(sourcePath));
        const entry = rawManifest.entry || rawManifest.main || rawManifest.module || "index.js";
        manifest = {
          id,
          name: String(rawManifest.name || id),
          version: String(rawManifest.version || "0.0.0"),
          apiVersion: "openclaw",
          kind: String(rawManifest.kind || "plugin"),
          entry,
          permissions: rawManifest.permissions || { tools: [], net: false, fs: false },
          engines: { openclaw: rawManifest.engines?.openclaw || "*" },
        };
        const entryPathCheck = path.resolve(sourcePath, manifest.entry);
        const rel = path.relative(sourcePath, entryPathCheck);
        if (rel.startsWith("..") || path.isAbsolute(rel)) {
          return { ok: false, reason: "entry path is outside the plugin folder", format, manifest, data: null };
        }
      }

      const entryPath = path.resolve(sourcePath, manifest.entry);
      try { await fs.access(entryPath); } catch {
        return { ok: false, reason: "missing entry", format, manifest, data: null };
      }
      const source = await fs.readFile(entryPath, "utf8").catch(() => "");
      const scan = scanOpenClawFeatures(source);
      if (scan.unsupported.length > 0) {
        const list = scan.unsupported.join(" and ");
        return { ok: false, reason: `uses ${list}, not supported here`, format, manifest, data: null };
      }
      return { ok: true, reason: "", format, manifest, data: { features: scan.used } };
    }

    const manifestPath = path.join(sourcePath, format === "claude" ? ".claude-plugin" : ".codex-plugin", "plugin.json");
    const rawManifest = await readJsonIfExists(manifestPath);
    if (!rawManifest || typeof rawManifest !== "object" || Array.isArray(rawManifest)) {
      return { ok: false, reason: "missing or invalid plugin.json", format, manifest: null, data: null };
    }
    const data = await collectClaudeLike(sourcePath);
    const id = sanitizeId(rawManifest.name || path.basename(sourcePath));
    const permissions = {
      tools: [],
      net: Object.values(data.mcpServers || {}).some((server) => server && typeof server.url === "string"),
      fs: Object.keys(data.hooks || {}).length > 0 || Object.keys(data.mcpServers || {}).length > 0,
    };
    const manifest = {
      id,
      name: String(rawManifest.name || path.basename(sourcePath)),
      version: String(rawManifest.version || "0.0.0"),
      apiVersion: `${format}-plugin`,
      kind: "plugin",
      entry: "",
      permissions,
      engines: {},
      description: String(rawManifest.description || ""),
      format,
    };
    return { ok: true, reason: "", format, manifest, data };
  }

  async function loadNightclawPlugin(plugin, normalized) {
    if (plugin.manifest?.apiVersion !== "openclaw") {
      const validation = validateManifest(plugin.manifest, plugin.dir);
      if (!validation.ok) {
        plugin.status = "rejected";
        plugin.reason = validation.reason;
        return;
      }
      plugin.manifest = validation.manifest;
    }
    const entryPath = path.resolve(plugin.dir, plugin.manifest.entry);
    try {
      await fs.access(entryPath);
    } catch {
      plugin.status = "rejected";
      plugin.reason = "missing entry";
      return;
    }
    const source = await fs.readFile(entryPath, "utf8");
    const compat = compatibilityCheck(plugin.manifest, source);
    if (!compat.ok) {
      plugin.status = "rejected";
      plugin.reason = compat.reason;
      return;
    }
    try {
      const loaded = await loadPluginModule({
        folder: plugin.dir,
        manifest: plugin.manifest,
        permissions: plugin.manifest.permissions || {},
        onCrash: (error) => recordCrash(plugin, error),
      });
      const api = makeApi(plugin, recordCrash);
      await loaded.factory(api);
      plugin.status = "accepted";
      plugin.reason = "";
    } catch (error) {
      plugin.crashCount += 1;
      if (plugin.crashCount >= 3) {
        plugin.enabled = false;
        plugin.status = "failed";
      } else {
        plugin.status = "failed";
      }
      plugin.reason = error instanceof Error ? error.message : String(error);
      plugin.instance = null;
    }
  }

  async function loadClaudeLikePlugin(plugin) {
    try {
      await closeMcp(plugin);
      plugin.instance = { tools: new Map(), commands: new Map(), hooks: plugin.hooks || {} };
      plugin.skills = plugin.skills || [];
      plugin.commands = plugin.commands || [];
      plugin.agents = plugin.agents || [];
      plugin.mcpClients = [];

      const mcpServers = plugin.mcpServers || {};
      for (const [serverName, serverConfig] of Object.entries(mcpServers)) {
        try {
          const { client, tools } = await createMcpTool(plugin, serverName, serverConfig, plugin.dir, env);
          plugin.mcpClients.push(client);
          for (const tool of tools) {
            const wrapped = async (input) => {
              if (!plugin.enabled) throw new Error(`${plugin.id} is disabled`);
              return tool.handler(input);
            };
            plugin.instance.tools.set(tool.name, { ...tool, handler: wrapped });
          }
        } catch (error) {
          // Keep plugin accepted even if one MCP server fails; record reason.
          plugin.reason = error instanceof Error ? error.message : String(error);
        }
      }
      if (plugin.reason && (plugin.instance.tools.size === 0 && Object.keys(mcpServers).length > 0)) {
        plugin.status = "failed";
      } else {
        plugin.status = "accepted";
        plugin.reason = "";
      }
    } catch (error) {
      plugin.status = "failed";
      plugin.reason = error instanceof Error ? error.message : String(error);
      plugin.instance = null;
    }
  }

  async function loadOne(plugin) {
    if (!plugin.builtIn && !plugin.enabled) {
      plugin.status = plugin.status === "failed" ? "failed" : "needs enable";
      await closeMcp(plugin);
      return;
    }
    if (plugin.builtIn) {
      if (plugin.manifest.kind === "provider") {
        await runProviderCheck(plugin);
      } else {
        plugin.status = "accepted";
      }
      return;
    }

    const normalized = await normalizePluginFolder(plugin.dir);
    if (!normalized.ok) {
      plugin.status = "rejected";
      plugin.reason = normalized.reason;
      plugin.instance = null;
      return;
    }
    plugin.format = normalized.format;
    plugin.manifest = normalized.manifest;
    if (normalized.data) {
      plugin.skills = normalized.data.skills;
      plugin.commands = normalized.data.commands;
      plugin.agents = normalized.data.agents;
      plugin.hooks = normalized.data.hooks;
      plugin.mcpServers = normalized.data.mcpServers;
    }
    if (!plugin.skills) plugin.skills = [];
    if (!plugin.commands) plugin.commands = [];
    if (!plugin.agents) plugin.agents = [];
    if (!plugin.hooks) plugin.hooks = {};
    if (!plugin.mcpServers) plugin.mcpServers = {};
    if (normalized.data?.features) plugin.features = normalized.data.features;
    if (!Array.isArray(plugin.features)) plugin.features = [];

    if (plugin.format === "nightclaw" || plugin.format === "openclaw") {
      await loadNightclawPlugin(plugin, normalized);
    } else {
      await loadClaudeLikePlugin(plugin);
    }
  }

  async function scan() {
    await fs.mkdir(pluginsDir, { recursive: true });
    const state = await readState();
    let entries = [];
    try {
      entries = await fs.readdir(pluginsDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const dir = path.join(pluginsDir, entry.name);
      const format = await detectPluginFormat(dir);
      let manifest = null;
      let id = entry.name;
      if (format === "nightclaw" || format === "openclaw") {
        try {
          manifest = JSON.parse(await fs.readFile(path.join(dir, "nightclaw-plugin.json"), "utf8"));
        } catch {
          manifest = null;
        }
      } else if (format === "claude" || format === "codex") {
        const raw = await readJsonIfExists(path.join(dir, format === "claude" ? ".claude-plugin" : ".codex-plugin", "plugin.json"));
        if (raw && typeof raw === "object") {
          manifest = { id: sanitizeId(raw.name || entry.name), name: raw.name || entry.name, version: raw.version || "0.0.0" };
        }
      }
      if (manifest && manifest.id) id = manifest.id;
      if (plugins.has(id)) continue;
      const plugin = {
        id,
        dir,
        format: format || "unknown",
        origin: format === "claude" ? "Claude" : format === "codex" ? "Codex" : format === "openclaw" ? "OpenClaw" : format === "nightclaw" ? "NightClaw" : "Unknown",
        manifest: manifest || { id, name: entry.name, version: "0.0.0", kind: "plugin", permissions: {} },
        status: "rejected",
        reason: "",
        enabled: state[id]?.enabled === true,
        crashCount: state[id]?.crashCount || 0,
        instance: null,
        builtIn: false,
        available: null,
        providerReason: "",
        skills: [],
        commands: [],
        agents: [],
        hooks: {},
        mcpServers: {},
        mcpClients: [],
        features: [],
      };
      plugins.set(id, plugin);
      await loadOne(plugin);
    }
    await writeState();
  }

  async function installFromPath(sourcePath) {
    const resolved = path.resolve(sourcePath);
    const normalized = await normalizePluginFolder(resolved);
    if (!normalized.ok) throw new Error(normalized.reason);
    const id = normalized.manifest.id;
    if (plugins.has(id)) throw new Error(`plugin already installed: ${id}`);
    const target = path.join(pluginsDir, id);
    await fs.mkdir(pluginsDir, { recursive: true });
    await fs.cp(resolved, target, { recursive: true });
    const plugin = {
      id,
      dir: target,
      format: normalized.format,
      origin: normalized.format === "claude" ? "Claude" : normalized.format === "codex" ? "Codex" : normalized.format === "openclaw" ? "OpenClaw" : "NightClaw",
      manifest: normalized.manifest,
      status: "needs enable",
      reason: "",
      enabled: false,
      crashCount: 0,
      instance: null,
      builtIn: false,
      available: null,
      providerReason: "",
      skills: normalized.data?.skills || [],
      commands: normalized.data?.commands || [],
      agents: normalized.data?.agents || [],
      hooks: normalized.data?.hooks || {},
      mcpServers: normalized.data?.mcpServers || {},
      mcpClients: [],
      features: normalized.data?.features || [],
    };
    plugins.set(id, plugin);
    await writeState();
    return plugin;
  }

  async function installFromGit(url) {
    await fs.mkdir(pluginsDir, { recursive: true });
    const temp = path.join(os.tmpdir(), `nightclaw-plugin-${Date.now()}`);
    try {
      await execFileAsync("git", ["clone", "--depth", "1", url, temp], { timeout: 60000 });
    } catch (error) {
      throw new Error(`git clone failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      return await installFromPath(temp);
    } finally {
      await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    }
  }

  function registerBuiltInProvider(id, name) {
    const manifest = defaultManifest({ id, name, version: "1.0.0", kind: "provider", engines: {} });
    const plugin = {
      id,
      dir: null,
      format: "nightclaw",
      origin: "NightClaw",
      manifest,
      status: "accepted",
      reason: "detected on box, not used yet",
      enabled: true,
      crashCount: 0,
      instance: { tools: new Map(), commands: new Map(), hooks: {} },
      builtIn: true,
      available: null,
      providerReason: "detected on box, not used yet",
      skills: [],
      commands: [],
      agents: [],
      hooks: {},
      mcpServers: {},
      mcpClients: [],
      features: [],
      check: null,
    };
    plugins.set(id, plugin);
  }

  async function runProviderCheck(plugin) {
    plugin.available = null;
    plugin.providerReason = "detected on box, not used yet";
    plugin.status = "accepted";
    plugin.reason = plugin.providerReason;
  }

  async function init() {
    await scan();
    registerBuiltInProvider("codex-cli", "Codex CLI");
    registerBuiltInProvider("claude-cli", "Claude CLI");
    for (const plugin of plugins.values()) {
      if (plugin.builtIn && plugin.manifest.kind === "provider") {
        await runProviderCheck(plugin);
      }
    }
    await writeState();
  }

  function list() {
    return Array.from(plugins.values()).map((plugin) => ({
      id: plugin.id,
      name: plugin.manifest?.name || plugin.id,
      version: plugin.manifest?.version || "",
      kind: plugin.manifest?.kind || "",
      format: plugin.format || "unknown",
      origin: plugin.origin || "Unknown",
      status: plugin.status,
      reason: plugin.reason || plugin.providerReason || "",
      enabled: plugin.enabled,
      crashCount: plugin.crashCount,
      builtIn: plugin.builtIn,
      available: plugin.available,
      permissions: plugin.manifest?.permissions || {},
      tools: plugin.instance ? Array.from(plugin.instance.tools.keys()) : [],
      features: Array.isArray(plugin.features) ? plugin.features : [],
      commands: Array.isArray(plugin.commands) ? plugin.commands.map((c) => c.name) : (plugin.instance ? Array.from(plugin.instance.commands.keys()) : []),
      skills: Array.isArray(plugin.skills) ? plugin.skills.map((s) => s.name) : [],
      agents: Array.isArray(plugin.agents) ? plugin.agents.map((a) => a.name) : [],
    }));
  }

  async function enable(id) {
    const plugin = plugins.get(id);
    if (!plugin) throw new Error(`unknown plugin: ${id}`);
    plugin.enabled = true;
    plugin.crashCount = 0;
    if (plugin.builtIn) {
      await runProviderCheck(plugin);
    } else {
      await loadOne(plugin);
    }
    await writeState();
    return plugin;
  }

  async function disable(id) {
    const plugin = plugins.get(id);
    if (!plugin) throw new Error(`unknown plugin: ${id}`);
    plugin.enabled = false;
    await closeMcp(plugin);
    if (plugin.status !== "failed") plugin.status = "needs enable";
    plugin.instance = plugin.builtIn ? plugin.instance : null;
    await writeState();
    return plugin;
  }

  async function remove(id) {
    const plugin = plugins.get(id);
    if (!plugin) throw new Error(`unknown plugin: ${id}`);
    if (plugin.builtIn) throw new Error("built-in plugin cannot be removed");
    await closeMcp(plugin);
    plugins.delete(id);
    await fs.rm(plugin.dir, { recursive: true, force: true }).catch(() => {});
    await writeState();
  }

  function getTools() {
    const out = [];
    for (const plugin of plugins.values()) {
      if (!plugin.enabled || plugin.status !== "accepted") continue;
      if (!plugin.instance) continue;
      for (const tool of plugin.instance.tools.values()) out.push({ pluginId: plugin.id, ...tool });
    }
    return out;
  }

  function getSkills() {
    const out = [];
    for (const plugin of plugins.values()) {
      if (!plugin.enabled || plugin.status !== "accepted") continue;
      for (const skill of plugin.skills || []) {
        out.push({ pluginId: plugin.id, ...skill });
      }
    }
    return out;
  }

  function getCommands() {
    const out = [];
    for (const plugin of plugins.values()) {
      if (!plugin.enabled || plugin.status !== "accepted") continue;
      for (const command of plugin.commands || []) {
        out.push({ pluginId: plugin.id, ...command });
      }
      if (plugin.instance) {
        for (const command of plugin.instance.commands.values()) {
          out.push({ pluginId: plugin.id, ...command });
        }
      }
    }
    return out;
  }

  function getAgents() {
    const out = [];
    for (const plugin of plugins.values()) {
      if (!plugin.enabled || plugin.status !== "accepted") continue;
      for (const agent of plugin.agents || []) {
        out.push({ pluginId: plugin.id, ...agent });
      }
    }
    return out;
  }

  async function runHook(hook, payload) {
    return new Promise((resolve) => {
      const child = spawn(hook.command, {
        cwd: hook.cwd || pluginsDir,
        shell: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: process.env,
      });
      child.unref();
      /** @type {any} */ (child.stdin)?.unref();
      /** @type {any} */ (child.stdout)?.unref();
      /** @type {any} */ (child.stderr)?.unref();
      let stdout = "";
      let stderr = "";
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill("SIGKILL"); } catch {}
        resolve({ ok: false, error: "hook timed out", stdout, stderr });
      }, Math.max(1000, Number(hook.timeout) || 30000));
      child.stdout.on("data", (chunk) => { stdout += String(chunk); });
      child.stderr.on("data", (chunk) => { stderr += String(chunk); });
      child.on("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, error: error.message, stdout, stderr });
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: code === 0, exitCode: code, stdout, stderr });
      });
      try {
        child.stdin.write(JSON.stringify(payload || {}));
        child.stdin.end();
      } catch {}
    });
  }

  async function runHooks(event, payload) {
    const results = [];
    for (const plugin of plugins.values()) {
      if (!plugin.enabled || plugin.status !== "accepted") continue;
      const hooksForEvent = (plugin.hooks && plugin.hooks[event]) || [];
      for (const hook of hooksForEvent) {
        if (hook.matcher && hook.matcher !== "*" && payload?.toolName && hook.matcher !== payload.toolName) {
          try {
            const regex = new RegExp(hook.matcher);
            if (!regex.test(String(payload.toolName))) continue;
          } catch {
            if (hook.matcher !== payload.toolName) continue;
          }
        }
        const result = await runHook({ ...hook, cwd: plugin.dir }, payload);
        results.push({ pluginId: plugin.id, event, ...result });
      }
    }
    return results;
  }

  return {
    init,
    list,
    installFromPath,
    installFromGit,
    enable,
    disable,
    remove,
    getTools,
    getSkills,
    getCommands,
    getAgents,
    runHooks,
    pluginsDir,
  };
}
