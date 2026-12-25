import fs from "node:fs/promises";
import path from "node:path";

/** @param {unknown} value */
export function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Merge plain objects. Arrays and primitives from `override` replace values
 * from `base`. Undefined values are ignored.
 * @param {Record<string, any>} base
 * @param {Record<string, any>} override
 * @returns {Record<string, any>}
 */
export function deepMerge(base, override) {
  /** @type {Record<string, any>} */
  const out = { ...base };
  if (!isObject(override)) {
    return out;
  }
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) {
      continue;
    }
    if (isObject(value) && isObject(out[key])) {
      out[key] = deepMerge(out[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * @param {string} input
 * @param {string} homedir
 * @returns {string}
 */
export function expandHome(input, homedir) {
  if (input === "~") {
    return homedir;
  }
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(homedir, input.slice(2));
  }
  return input;
}

/**
 * Replace `${NAME}` references with environment values. Unknown names become
 * an empty string.
 * @param {string} value
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function expandEnvRefs(value, env) {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/gu, (_match, name) => env[name] ?? "");
}

/**
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
export async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {string} filePath
 * @param {string | null} fallback
 * @returns {Promise<string | null>}
 */
export async function readTextFile(filePath, fallback = null) {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return fallback;
  }
}

/**
 * @param {string} filePath
 * @param {any} fallback
 * @returns {Promise<any>}
 */
export async function readJsonFile(filePath, fallback = null) {
  const text = await readTextFile(filePath, null);
  if (text === null) {
    return fallback;
  }
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * @param {string} filePath
 * @param {string} content
 * @returns {Promise<void>}
 */
export async function writeFileAtomic(filePath, content) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempPath, content, "utf8");
  await fs.rename(tempPath, filePath);
}

/**
 * @param {string} filePath
 * @param {any} value
 * @returns {Promise<void>}
 */
export async function writeJsonFile(filePath, value) {
  await writeFileAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * @param {string} filePath
 * @param {string} content
 * @returns {Promise<void>}
 */
export async function appendTextFile(filePath, content) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, content, "utf8");
}

/**
 * Sleep for `ms` milliseconds. Resolves early when the signal aborts.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function sleep(ms, signal) {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      resolve();
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * @param {string} value
 * @param {number} limit
 * @returns {string}
 */
export function truncate(value, limit) {
  const trimmed = value.trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, Math.max(0, limit - 1))}…`;
}

/**
 * @param {string} value
 * @param {number} limit
 * @returns {string}
 */
export function oneLine(value, limit) {
  return truncate(value.replace(/\s+/gu, " "), limit);
}

/**
 * Return the last `limit` characters of a string.
 * @param {string} value
 * @param {number} limit
 * @returns {string}
 */
export function tailText(value, limit) {
  return value.length <= limit ? value : value.slice(value.length - limit);
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} [min]
 * @param {number} [max]
 * @returns {number}
 */
export function numberOr(value, fallback, min = -Infinity, max = Infinity) {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}

/**
 * @param {string} value
 * @returns {string}
 */
export function sanitizeId(value) {
  return String(value).replace(/[^A-Za-z0-9._-]/gu, "_");
}

/**
 * @param {number} timestampMs
 * @returns {string}
 */
export function formatClock(timestampMs) {
  const date = new Date(timestampMs);
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
