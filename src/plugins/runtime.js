import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { validateManifest, compatibilityCheck, loadPluginModule } from "./loader.js";

const execFileAsync = promisify(execFile);

function defaultManifest(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    version: overrides.version || "0.0.0",
    apiVersion: "nightclaw-1",
    kind: overrides.kind,
    entry: "index.js",
    permissions: { tools: [], net: false, fs: false },
    engines: overrides.engines || {},
  };
}

export function createPluginManager(options) {
  const pluginsDir = options.pluginsDir;
  const env = options.env || process.env;
  const now = options.now || Date.now;
  /** @type {Map<string, any>} */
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

  function makeApi(plugin) {
    const tools = new Map();
    const commands = new Map();
    const hooks = { onTurnStart: /** @type {any[]} */ ([]), onMessage: /** @type {any[]} */ ([]), onToolCall: /** @type {any[]} */ ([]), onTurnEnd: /** @type {any[]} */ ([]) };
    const logger = {
      info: (...args) => {},
      warn: (...args) => {},
      error: (...args) => {},
    };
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
          if (!plugin.enabled) throw new Error(`${plugin.manifest.id} is disabled`);
          if (tool.needsNet && !plugin.manifest.permissions?.net) {
            throw new Error(`${plugin.manifest.id} does not have net permission`);
          }
          if (tool.needsFs && !plugin.manifest.permissions?.fs) {
            throw new Error(`${plugin.manifest.id} does not have fs permission`);
          }
          try {
            return await tool.handler(input);
          } catch (error) {
            recordCrash(plugin, error instanceof Error ? error : new Error(String(error)));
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
    };
    plugin.instance = { tools, commands, hooks };
    return api;
  }

  async function loadOne(plugin) {
    if (!plugin.enabled) {
      plugin.status = "disabled";
      return;
    }
    const validation = validateManifest(plugin.manifest, plugin.dir);
    if (!validation.ok) {
      plugin.status = "rejected";
      plugin.reason = validation.reason;
      return;
    }
    plugin.manifest = validation.manifest;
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
    // permission gate: reject unknown permissions already validated.
    try {
      const loaded = await loadPluginModule({
        folder: plugin.dir,
        manifest: plugin.manifest,
        permissions: plugin.manifest.permissions || {},
        onCrash: (error) => recordCrash(plugin, error),
      });
      const api = makeApi(plugin);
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
      let manifest = null;
      try {
        manifest = JSON.parse(await fs.readFile(path.join(dir, "nightclaw-plugin.json"), "utf8"));
      } catch {
        manifest = null;
      }
      if (!manifest) continue;
      if (plugins.has(manifest.id || entry.name)) continue;
      const id = manifest.id || entry.name;
      const plugin = {
        id,
        dir,
        manifest,
        status: "rejected",
        reason: "",
        enabled: state[id]?.enabled !== false,
        crashCount: state[id]?.crashCount || 0,
        instance: null,
        builtIn: false,
        available: null,
        providerReason: "",
      };
      plugins.set(id, plugin);
      await loadOne(plugin);
    }
    await writeState();
  }

  async function installFromPath(sourcePath) {
    const resolved = path.resolve(sourcePath);
    let manifest;
    try {
      manifest = JSON.parse(await fs.readFile(path.join(resolved, "nightclaw-plugin.json"), "utf8"));
    } catch {
      throw new Error("nightclaw-plugin.json not found");
    }
    const validation = validateManifest(manifest, resolved);
    if (!validation.ok) throw new Error(validation.reason);
    const compatSource = await fs.readFile(path.resolve(resolved, validation.manifest.entry), "utf8").catch(() => "");
    const compat = compatibilityCheck(validation.manifest, compatSource);
    if (!compat.ok) throw new Error(compat.reason);
    const id = validation.manifest.id;
    if (plugins.has(id)) throw new Error(`plugin already installed: ${id}`);
    const target = path.join(pluginsDir, id);
    await fs.cp(resolved, target, { recursive: true });
    const plugin = {
      id,
      dir: target,
      manifest: validation.manifest,
      status: "accepted",
      reason: "",
      enabled: true,
      crashCount: 0,
      instance: null,
      builtIn: false,
      available: null,
      providerReason: "",
    };
    plugins.set(id, plugin);
    await loadOne(plugin);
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

  function registerBuiltInProvider(id, name, check) {
    const manifest = defaultManifest({ id, name, version: "1.0.0", kind: "provider", engines: {} });
    const plugin = {
      id,
      dir: null,
      manifest,
      status: "accepted",
      reason: "",
      enabled: true,
      crashCount: 0,
      instance: { tools: new Map(), commands: new Map(), hooks: {} },
      builtIn: true,
      available: false,
      providerReason: "",
      check,
    };
    plugins.set(id, plugin);
  }

  async function runProviderCheck(plugin) {
    try {
      const result = await plugin.check();
      plugin.available = Boolean(result?.available);
      plugin.providerReason = result?.reason || "";
      if (!plugin.available) {
        plugin.status = "failed";
        plugin.reason = plugin.providerReason;
      } else {
        plugin.status = "accepted";
        plugin.reason = "";
      }
    } catch (error) {
      plugin.available = false;
      plugin.providerReason = error instanceof Error ? error.message : String(error);
      plugin.status = "failed";
      plugin.reason = plugin.providerReason;
    }
  }

  async function init() {
    await scan();
    // built-in providers
    registerBuiltInProvider("codex-cli", "Codex CLI", async () => {
      try {
        await execFileAsync("codex", ["--version"], { timeout: 5000 });
        return { available: true, reason: "" };
      } catch (error) {
        return { available: false, reason: "codex CLI is not installed or not on PATH" };
      }
    });
    registerBuiltInProvider("claude-cli", "Claude CLI", async () => {
      try {
        await execFileAsync("claude", ["--version"], { timeout: 5000 });
        return { available: true, reason: "" };
      } catch (error) {
        return { available: false, reason: "claude CLI is not installed or not on PATH" };
      }
    });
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
      status: plugin.status,
      reason: plugin.reason || plugin.providerReason || "",
      enabled: plugin.enabled,
      crashCount: plugin.crashCount,
      builtIn: plugin.builtIn,
      available: plugin.available,
      permissions: plugin.manifest?.permissions || {},
      tools: plugin.instance ? Array.from(plugin.instance.tools.keys()) : [],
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
    plugin.status = "disabled";
    plugin.instance = plugin.builtIn ? plugin.instance : null;
    await writeState();
    return plugin;
  }

  async function remove(id) {
    const plugin = plugins.get(id);
    if (!plugin) throw new Error(`unknown plugin: ${id}`);
    if (plugin.builtIn) throw new Error("built-in plugin cannot be removed");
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

  return {
    init,
    list,
    installFromPath,
    installFromGit,
    enable,
    disable,
    remove,
    getTools,
    pluginsDir,
  };
}
