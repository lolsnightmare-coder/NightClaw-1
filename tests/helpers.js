import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createLoopPaths, normalizeConfig, resolvePaths } from "../src/config.js";

/**
 * @param {string} [prefix]
 */
export async function makeTempDir(prefix = "nightclaw-test-") {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

/**
 * @param {string} tmp
 * @param {Record<string, any>} [overrides]
 */
export function makeConfig(tmp, overrides = {}) {
  const env = { NIGHTCLAW_HOME: path.join(tmp, ".nightclaw"), NIGHTCLAW_LEGACY_HOME: path.join(tmp, ".no-legacy") };
  const paths = resolvePaths(env, tmp, tmp);
  const config = normalizeConfig(
    {
      loop: { workspaceDir: path.join(tmp, "workspace"), idleMs: 10, waitForWake: false },
      ...overrides,
    },
    { paths, env, homedir: tmp, cwd: tmp },
  );
  return { config, paths };
}

/**
 * @param {string} tmp
 * @param {any} config
 */
export function makeLoopPaths(tmp, config) {
  return createLoopPaths(path.join(tmp, "loop"), config);
}
