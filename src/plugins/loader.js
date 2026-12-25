import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";

/**
 * Detect the plugin format in a folder.
 * @param {string} folder
 * @returns {Promise<"nightclaw" | "openclaw" | "claude" | "codex" | null>}
 */
export async function detectPluginFormat(folder) {
  try {
    await fs.access(path.join(folder, ".claude-plugin", "plugin.json"));
    return "claude";
  } catch {}
  try {
    await fs.access(path.join(folder, ".codex-plugin", "plugin.json"));
    return "codex";
  } catch {}
  let nightclawManifest = null;
  try {
    nightclawManifest = JSON.parse(await fs.readFile(path.join(folder, "nightclaw-plugin.json"), "utf8"));
  } catch {
    nightclawManifest = null;
  }
  if (nightclawManifest && typeof nightclawManifest === "object") {
    const engines = nightclawManifest.engines && typeof nightclawManifest.engines === "object" ? nightclawManifest.engines : {};
    if (Object.prototype.hasOwnProperty.call(engines, "openclaw")) return "openclaw";
    return "nightclaw";
  }
  try {
    await fs.access(path.join(folder, "openclaw.plugin.json"));
    return "openclaw";
  } catch {}
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(folder, "package.json"), "utf8"));
    if (pkg && typeof pkg === "object" && (pkg.openclaw || pkg.openclawPlugin)) return "openclaw";
  } catch {}
  return null;
}

export const SUPPORTED_OPENCLAW_FEATURES = new Set(["registerTool", "registerCommand", "registerHook", "api.logger"]);

const OPENCLAW_PROP_MAP = {
  on: "registerHook",
  hooks: "registerHook",
  registerHook: "registerHook",
  registerTool: "registerTool",
  registerCommand: "registerCommand",
  registerProvider: "registerProvider",
  registerHttpRoute: "registerHttpRoute",
  registerWebhook: "registerWebhook",
  registerService: "registerService",
  registerCli: "registerCli",
  logger: "api.logger",
  pluginConfig: "api.pluginConfig",
  config: "secrets/config read",
  secrets: "secrets/config read",
  workspace: "workspace path access",
  workspaceDir: "workspace path access",
  workspacePath: "workspace path access",
};

/**
 * Static-scan an OpenClaw plugin source for the features it uses.
 * @param {string} source
 * @returns {{ used: string[], supported: string[], unsupported: string[] }}
 */
export function scanOpenClawFeatures(source) {
  const used = new Set();
  const text = String(source || "");
  const importRegex = /(?:import\s+(?:[^'"\n]*?\s+from\s+)?['"]([^'"]+)['"]|require\s*\(\s*['"]([^'"]+)['"]\s*\))/g;
  let match;
  while ((match = importRegex.exec(text))) {
    const mod = match[1] || match[2];
    if (mod === "openclaw" || String(mod).startsWith("openclaw/")) {
      used.add("openclaw import");
    }
  }
  const apiRegex = /\bapi\.([A-Za-z0-9_]+)/g;
  while ((match = apiRegex.exec(text))) {
    const prop = match[1];
    const feature = Object.prototype.hasOwnProperty.call(OPENCLAW_PROP_MAP, prop)
      ? OPENCLAW_PROP_MAP[prop]
      : prop.startsWith("register")
        ? prop
        : `api.${prop}`;
    used.add(feature);
  }
  const usedList = Array.from(used);
  const supported = usedList.filter((feature) => SUPPORTED_OPENCLAW_FEATURES.has(feature));
  const unsupported = usedList.filter((feature) => !SUPPORTED_OPENCLAW_FEATURES.has(feature));
  return { used: usedList, supported, unsupported };
}

const SUPPORTED_PERMISSIONS = new Set(["tools", "net", "fs"]);
const SUPPORTED_KINDS = new Set(["tool", "command", "provider", "ui"]);
const OPENCLAW_ONLY_APIS = [
  "registerHttpRoute",
  "registerChannel",
  "runtime.subagent",
  "openclaw",
];

/**
 * @param {unknown} manifest
 * @param {string} folder
 * @returns {{ ok: boolean, reason: string, manifest: any }}
 */
export function validateManifest(manifest, folder) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { ok: false, reason: "manifest must be an object", manifest: null };
  }
  const m = /** @type {any} */ (manifest);
  if (typeof m.id !== "string" || !/^[a-z0-9][a-z0-9._-]*$/i.test(m.id)) {
    return { ok: false, reason: "missing or invalid id", manifest: m };
  }
  if (typeof m.name !== "string" || m.name.trim() === "") {
    return { ok: false, reason: "missing name", manifest: m };
  }
  if (typeof m.version !== "string" || m.version.trim() === "") {
    return { ok: false, reason: "missing version", manifest: m };
  }
  if (m.apiVersion !== "nightclaw-1") {
    return { ok: false, reason: `unknown apiVersion: ${String(m.apiVersion)}`, manifest: m };
  }
  if (!SUPPORTED_KINDS.has(m.kind)) {
    return { ok: false, reason: `unknown kind: ${String(m.kind)}`, manifest: m };
  }
  if (typeof m.entry !== "string" || m.entry.trim() === "") {
    return { ok: false, reason: "missing entry", manifest: m };
  }
  const entryPath = path.resolve(folder, m.entry);
  const relative = path.relative(folder, entryPath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return { ok: false, reason: "entry path is outside the plugin folder", manifest: m };
  }
  if (m.permissions !== undefined) {
    if (typeof m.permissions !== "object" || m.permissions === null || Array.isArray(m.permissions)) {
      return { ok: false, reason: "permissions must be an object", manifest: m };
    }
    for (const key of Object.keys(m.permissions)) {
      if (!SUPPORTED_PERMISSIONS.has(key)) {
        return { ok: false, reason: `permission not granted by NightClaw: ${key}`, manifest: m };
      }
    }
    if (m.permissions.tools !== undefined && (!Array.isArray(m.permissions.tools) || m.permissions.tools.some((t) => typeof t !== "string"))) {
      return { ok: false, reason: "permissions.tools must be an array of strings", manifest: m };
    }
    if (m.permissions.net !== undefined && typeof m.permissions.net !== "boolean") {
      return { ok: false, reason: "permissions.net must be a boolean", manifest: m };
    }
    if (m.permissions.fs !== undefined && typeof m.permissions.fs !== "boolean") {
      return { ok: false, reason: "permissions.fs must be a boolean", manifest: m };
    }
  }
  if (m.engines !== undefined) {
    if (typeof m.engines !== "object" || m.engines === null || Array.isArray(m.engines)) {
      return { ok: false, reason: "engines must be an object", manifest: m };
    }
  }
  return { ok: true, reason: "", manifest: m };
}

/**
 * @param {any} manifest
 * @param {string} source
 * @returns {{ ok: boolean, reason: string }}
 */
export function compatibilityCheck(manifest, source) {
  const engines = manifest?.engines && typeof manifest.engines === "object" ? manifest.engines : {};
  const saysOpenClaw = Object.prototype.hasOwnProperty.call(engines, "openclaw");
  if (saysOpenClaw) {
    for (const api of OPENCLAW_ONLY_APIS) {
      if (source.includes(api)) {
        return { ok: false, reason: "needs the OpenClaw runtime, not supported" };
      }
    }
    // Accept only simple plugins that register plain tools.
    if (!source.includes("registerTool")) {
      return { ok: false, reason: "needs the OpenClaw runtime, not supported" };
    }
  }
  return { ok: true, reason: "" };
}

/**
 * Transform and run a plugin entry in an isolated vm context.
 * @param {{ folder: string, manifest: any, permissions: any, onCrash: (error: Error) => void }} input
 * @returns {Promise<any>}
 */
export async function loadPluginModule(input) {
  const entryPath = path.resolve(input.folder, input.manifest.entry);
  const source = await fs.readFile(entryPath, "utf8");
  const compat = compatibilityCheck(input.manifest, source);
  if (!compat.ok) {
    const error = new Error(compat.reason);
    throw error;
  }
  const transformed = source.replace(/export\s+default\s+/g, "module.exports.default = ");
  const sandbox = /** @type {any} */ ({
    module: { exports: {} },
    exports: null,
    console: {
      log: (...args) => {},
      info: (...args) => {},
      warn: (...args) => {},
      error: (...args) => {},
    },
    setTimeout,
    clearTimeout,
    fetch: input.permissions?.net
      ? fetch.bind(globalThis)
      : () => {
          throw new Error(`${input.manifest.id} does not have net permission`);
        },
    fs: input.permissions?.fs
      ? {
          readFile: fs.readFile.bind(fs),
          writeFile: fs.writeFile.bind(fs),
        }
      : {
          readFile: () => {
            throw new Error(`${input.manifest.id} does not have fs permission`);
          },
          writeFile: () => {
            throw new Error(`${input.manifest.id} does not have fs permission`);
          },
        },
  });
  sandbox.exports = sandbox.module.exports;
  const context = vm.createContext(sandbox, { name: `plugin:${input.manifest.id}` });
  const script = new vm.Script(`${transformed}\n;module.exports;`, { filename: entryPath });
  let exported;
  try {
    exported = script.runInContext(context, { timeout: 2000 });
  } catch (error) {
    input.onCrash(error instanceof Error ? error : new Error(String(error)));
    throw error;
  }
  const factory = typeof exported === "function" ? exported : exported?.default;
  if (typeof factory !== "function") {
    const error = new Error("plugin entry must export a function");
    input.onCrash(error);
    throw error;
  }
  return { factory, sandbox };
}
