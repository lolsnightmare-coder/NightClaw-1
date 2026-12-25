import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  deepMerge,
  expandEnvRefs,
  expandHome,
  fileExists,
  isObject,
  numberOr,
  writeJsonFile,
} from "./util.js";

export const APP_NAME = "NightClaw";
export const HOME_DIR_NAME = ".nightclaw";
export const CONFIG_FILE_NAME = "nightclaw.json";

/**
 * One-time migration source. NightClaw reads this legacy folder only to copy
 * settings, memory files and loop state into the NightClaw folder.
 */
export const LEGACY_HOME_DIR_NAME = ".openclaw";
export const LEGACY_CONFIG_FILE_NAME = "openclaw.json";

const MIGRATION_MARKER_NAME = ".migrated-from-legacy.json";

export const DEFAULT_CONFIG = {
  agent: {
    sessionPrefix: "nightclaw-loop",
    maxToolSteps: 24,
    maxTranscriptMessages: 160,
    turnTimeoutSeconds: 900,
    temperature: 0.2,
    maxTokens: 2048,
  },
  model: {
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:8080/v1",
    apiKey: "",
    model: "local",
    timeoutMs: 120000,
  },
  loop: {
    dailyHoursMin: 10,
    dailyHoursMax: 13,
    totalHoursGoal: 184,
    idleMs: 2000,
    workMinutes: 50,
    restMinutes: 10,
    missionFile: "AGENTS.md",
    workspaceDir: "",
    stopFile: "",
    waitForWake: true,
  },
  gateway: {
    host: "127.0.0.1",
    port: 18789,
    token: "",
    requireAuthForLocal: false,
    approveAll: false,
    alwaysAllow: [],
    approvalTimeoutMs: 30000,
  },
  memory: {
    dir: "",
  },
  tools: {
    shellTimeoutMs: 120000,
    maxOutputChars: 20000,
  },
};

/**
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [homedir]
 * @param {string} [cwd]
 */
export function resolvePaths(env = process.env, homedir = os.homedir(), cwd = process.cwd()) {
  const explicitHome = env.NIGHTCLAW_HOME?.trim();
  const home = explicitHome
    ? path.resolve(expandHome(explicitHome, homedir))
    : path.join(homedir, HOME_DIR_NAME);
  const explicitState = env.NIGHTCLAW_STATE_DIR?.trim();
  const stateDir = explicitState ? path.resolve(expandHome(explicitState, homedir)) : home;
  const explicitConfig = env.NIGHTCLAW_CONFIG_PATH?.trim();
  const configPath = explicitConfig
    ? path.resolve(expandHome(explicitConfig, homedir))
    : path.join(home, CONFIG_FILE_NAME);
  const explicitLegacy = env.NIGHTCLAW_LEGACY_HOME?.trim();
  const legacyHome = explicitLegacy
    ? path.resolve(expandHome(explicitLegacy, homedir))
    : path.join(homedir, LEGACY_HOME_DIR_NAME);
  const explicitLoopState = env.NIGHTCLAW_LOOP_STATE_DIR?.trim();
  const loopStateDir = explicitLoopState
    ? path.resolve(expandHome(explicitLoopState, homedir))
    : path.join(stateDir, "nightclaw-loop");
  return {
    home,
    stateDir,
    configPath,
    legacyHome,
    loopStateDir,
    cwd,
  };
}

/**
 * Copy legacy settings, memory files and loop state into the NightClaw folder.
 * Existing target files are never overwritten.
 * @param {ReturnType<typeof resolvePaths>} paths
 */
export async function migrateLegacyData(paths) {
  const markerPath = path.join(paths.home, MIGRATION_MARKER_NAME);
  if (await fileExists(markerPath)) {
    return { migrated: false, from: paths.legacyHome };
  }
  if (!(await fileExists(paths.legacyHome))) {
    return { migrated: false, from: paths.legacyHome };
  }
  try {
    await fs.mkdir(paths.home, { recursive: true });
    await fs.cp(paths.legacyHome, paths.home, {
      recursive: true,
      force: false,
      errorOnExist: false,
      filter: (source) => {
        const name = path.basename(source);
        return name !== "node_modules" && name !== ".git";
      },
    });
    const copiedLegacyConfig = path.join(paths.home, LEGACY_CONFIG_FILE_NAME);
    if (await fileExists(copiedLegacyConfig)) {
      if (await fileExists(paths.configPath)) {
        await fs.rm(copiedLegacyConfig, { force: true });
      } else {
        await fs.rename(copiedLegacyConfig, paths.configPath);
      }
    }
    await writeJsonFile(markerPath, {
      migratedAt: new Date().toISOString(),
      source: paths.legacyHome,
    });
    return { migrated: true, from: paths.legacyHome };
  } catch (error) {
    return {
      migrated: false,
      from: paths.legacyHome,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * @param {any} provider
 * @param {string} key
 * @returns {string | undefined}
 */
function providerModelId(provider, key) {
  if (isObject(provider) && Array.isArray(provider.models) && provider.models.length > 0) {
    const first = provider.models[0];
    if (typeof first === "string") {
      return first;
    }
    if (isObject(first) && typeof first.id === "string") {
      return first.id;
    }
  }
  return key || undefined;
}

/**
 * @param {Record<string, any>} merged
 * @param {Record<string, any>} raw
 */
function applyLegacyConfig(merged, raw) {
  const rawModel = isObject(raw.model) ? raw.model : null;
  const hasBaseUrl = Boolean(rawModel && typeof rawModel.baseUrl === "string" && rawModel.baseUrl);
  const rawProviders = isObject(raw.models) && isObject(raw.models.providers) ? raw.models.providers : null;
  const primary =
    isObject(raw.agents) &&
    isObject(raw.agents.defaults) &&
    isObject(raw.agents.defaults.model)
      ? raw.agents.defaults.model.primary
      : isObject(raw.agents) && isObject(raw.agents.defaults)
        ? raw.agents.defaults.model
        : undefined;
  if (!hasBaseUrl && rawProviders) {
    for (const [id, provider] of Object.entries(rawProviders)) {
      if (!isObject(provider) || typeof provider.baseUrl !== "string" || !provider.baseUrl) {
        continue;
      }
      merged.model.provider = id;
      merged.model.baseUrl = provider.baseUrl;
      if (typeof provider.apiKey === "string") {
        merged.model.apiKey = provider.apiKey;
      }
      const primaryId =
        typeof primary === "string" ? primary.slice(primary.indexOf("/") + 1) : undefined;
      merged.model.model =
        primaryId || providerModelId(provider, id) || merged.model.model;
      break;
    }
  }
  if (!hasBaseUrl && typeof primary === "string" && primary && !rawProviders) {
    merged.model.model = primary.includes("/") ? primary.slice(primary.indexOf("/") + 1) : primary;
  }
  const rawGateway = isObject(raw.gateway) ? raw.gateway : null;
  if (rawGateway && typeof rawGateway.bind === "string" && !(isObject(rawGateway) && typeof rawGateway.host === "string")) {
    const bind = rawGateway.bind.toLowerCase();
    merged.gateway.host = bind === "loopback" || bind === "tailscale" ? "127.0.0.1" : "0.0.0.0";
  }
}

/**
 * @param {Record<string, any>} raw
 * @param {{ paths: ReturnType<typeof resolvePaths>, env: Record<string, string | undefined>, homedir: string, cwd: string }} context
 */
export function normalizeConfig(raw, context) {
  const { paths, env, homedir, cwd } = context;
  const source = isObject(raw) ? raw : {};
  const base = structuredClone(DEFAULT_CONFIG);
  const merged = {
    agent: deepMerge(base.agent, isObject(source.agent) ? source.agent : {}),
    model: deepMerge(base.model, isObject(source.model) ? source.model : {}),
    loop: deepMerge(base.loop, isObject(source.loop) ? source.loop : {}),
    gateway: deepMerge(base.gateway, isObject(source.gateway) ? source.gateway : {}),
    memory: deepMerge(base.memory, isObject(source.memory) ? source.memory : {}),
    tools: deepMerge(base.tools, isObject(source.tools) ? source.tools : {}),
  };
  applyLegacyConfig(merged, source);

  const envBaseUrl = env.NIGHTCLAW_MODEL_BASE_URL?.trim();
  if (envBaseUrl) {
    merged.model.baseUrl = envBaseUrl;
  }
  const envApiKey = env.NIGHTCLAW_MODEL_API_KEY?.trim();
  if (envApiKey) {
    merged.model.apiKey = envApiKey;
  }
  const envModel = env.NIGHTCLAW_MODEL?.trim();
  if (envModel) {
    merged.model.model = envModel;
  }
  const envWorkspace = env.NIGHTCLAW_WORKSPACE_DIR?.trim();
  if (envWorkspace) {
    merged.loop.workspaceDir = envWorkspace;
  }
  const envHost = env.NIGHTCLAW_GATEWAY_HOST?.trim();
  if (envHost) {
    merged.gateway.host = envHost;
  }

  const workspaceInput = String(merged.loop.workspaceDir || cwd).trim() || cwd;
  const workspaceDir = path.resolve(expandHome(workspaceInput, homedir));

  const model = {
    provider: String(merged.model.provider || "").trim() || "openai-compatible",
    baseUrl: String(merged.model.baseUrl || "").trim() || String(DEFAULT_CONFIG.model.baseUrl),
    apiKey: expandEnvRefs(String(merged.model.apiKey ?? ""), env),
    model: String(merged.model.model || "").trim() || String(DEFAULT_CONFIG.model.model),
    timeoutMs: numberOr(merged.model.timeoutMs, DEFAULT_CONFIG.model.timeoutMs, 1000, 3_600_000),
  };

  const loop = {
    dailyHoursMin: numberOr(merged.loop.dailyHoursMin, DEFAULT_CONFIG.loop.dailyHoursMin, 0, 24),
    dailyHoursMax: numberOr(merged.loop.dailyHoursMax, DEFAULT_CONFIG.loop.dailyHoursMax, 0, 24),
    totalHoursGoal: numberOr(merged.loop.totalHoursGoal, DEFAULT_CONFIG.loop.totalHoursGoal, 0, 100000),
    idleMs: numberOr(merged.loop.idleMs, DEFAULT_CONFIG.loop.idleMs, 0, 86_400_000),
    workMinutes: numberOr(merged.loop.workMinutes, DEFAULT_CONFIG.loop.workMinutes, 1, 1440),
    restMinutes: numberOr(merged.loop.restMinutes, DEFAULT_CONFIG.loop.restMinutes, 1, 1440),
    missionFile: String(merged.loop.missionFile || DEFAULT_CONFIG.loop.missionFile),
    workspaceDir,
    stopFile: merged.loop.stopFile
      ? path.resolve(workspaceDir, expandHome(String(merged.loop.stopFile), homedir))
      : "",
    waitForWake: merged.loop.waitForWake !== false,
  };
  if (loop.dailyHoursMax < loop.dailyHoursMin) {
    loop.dailyHoursMax = loop.dailyHoursMin;
  }

  const portOverride = env.NIGHTCLAW_GATEWAY_PORT?.trim();
  const gateway = {
    host: String(merged.gateway.host || DEFAULT_CONFIG.gateway.host).trim() || "127.0.0.1",
    port: numberOr(
      portOverride ? Number(portOverride) : merged.gateway.port,
      DEFAULT_CONFIG.gateway.port,
      1,
      65535,
    ),
    token: String(merged.gateway.token ?? "").trim(),
    requireAuthForLocal: merged.gateway.requireAuthForLocal === true,
    approveAll: merged.gateway.approveAll === true,
    alwaysAllow: Array.isArray(merged.gateway.alwaysAllow) ? merged.gateway.alwaysAllow.map(String) : [],
    approvalTimeoutMs: numberOr(merged.gateway.approvalTimeoutMs, DEFAULT_CONFIG.gateway.approvalTimeoutMs, 1000, 600000),
  };

  const memoryDir = String(merged.memory.dir || "").trim();
  const memory = {
    dir: memoryDir ? path.resolve(expandHome(memoryDir, homedir)) : "",
  };

  const tools = {
    shellTimeoutMs: numberOr(merged.tools.shellTimeoutMs, DEFAULT_CONFIG.tools.shellTimeoutMs, 1000, 86_400_000),
    maxOutputChars: numberOr(merged.tools.maxOutputChars, DEFAULT_CONFIG.tools.maxOutputChars, 1000, 1_000_000),
  };

  const agent = {
    sessionPrefix: String(merged.agent.sessionPrefix || "").trim() || String(DEFAULT_CONFIG.agent.sessionPrefix),
    maxToolSteps: numberOr(merged.agent.maxToolSteps, DEFAULT_CONFIG.agent.maxToolSteps, 1, 200),
    maxTranscriptMessages: numberOr(
      merged.agent.maxTranscriptMessages,
      DEFAULT_CONFIG.agent.maxTranscriptMessages,
      20,
      2000,
    ),
    turnTimeoutSeconds: numberOr(
      merged.agent.turnTimeoutSeconds,
      DEFAULT_CONFIG.agent.turnTimeoutSeconds,
      1,
      86_400,
    ),
    temperature: numberOr(merged.agent.temperature, DEFAULT_CONFIG.agent.temperature, 0, 2),
    maxTokens: numberOr(merged.agent.maxTokens, DEFAULT_CONFIG.agent.maxTokens, 1, 1_000_000),
  };

  return {
    agent,
    model,
    loop,
    gateway,
    memory,
    tools,
    stateDir: paths.stateDir,
    configPath: paths.configPath,
  };
}

/**
 * @param {any} options
 */
export async function loadConfig(options = {}) {
  const env = options.env ?? process.env;
  const homedir = options.homedir ?? os.homedir();
  const cwd = options.cwd ?? process.cwd();
  const paths = resolvePaths(env, homedir, cwd);
  /** @type {{ migrated: boolean, from?: string, error?: string }} */
  let migration = { migrated: false };
  if (options.migrate !== false) {
    migration = await migrateLegacyData(paths);
  }
  let raw = {};
  let configExists = false;
  try {
    const text = await fs.readFile(paths.configPath, "utf8");
    const parsed = JSON.parse(text);
    raw = isObject(parsed) ? parsed : {};
    configExists = true;
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Cannot read config ${paths.configPath}: ${message}`);
    }
  }
  const config = normalizeConfig(raw, { paths, env, homedir, cwd });
  return { config, paths, migration, raw, configExists };
}

/**
 * @param {string} stateDir
 * @param {any} [config]
 */
export function createLoopPaths(stateDir, config) {
  const resolved = path.resolve(stateDir);
  const memoryDir = config?.memory?.dir
    ? path.resolve(config.memory.dir)
    : path.join(resolved, "memory");
  const stopFile = config?.loop?.stopFile
    ? path.resolve(config.loop.stopFile)
    : path.join(resolved, "STOP");
  return {
    stateDir: resolved,
    stateFile: path.join(resolved, "state.json"),
    logFile: path.join(resolved, "agent_decisions.log"),
    memoryFile: path.join(resolved, "memory-note.md"),
    memoryDir,
    progressFile: path.join(resolved, "progress.md"),
    stopFile,
    sessionsDir: path.join(resolved, "sessions"),
    screenshotsDir: path.join(resolved, "screenshots"),
    chatInputFile: path.join(resolved, "chat-input.json"),
  };
}

/**
 * Copy the config with the API key hidden.
 * @param {any} config
 */
export function redactConfig(config) {
  const copy = structuredClone(config);
  if (copy?.model && typeof copy.model.apiKey === "string" && copy.model.apiKey) {
    copy.model.apiKey = "***";
  }
  return copy;
}
