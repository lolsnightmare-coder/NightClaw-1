import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  CONFIG_FILE_NAME,
  HOME_DIR_NAME,
  createLoopPaths,
  loadConfig,
  migrateLegacyData,
  normalizeConfig,
  redactConfig,
  resolvePaths,
} from "../src/config.js";
import { makeTempDir } from "./helpers.js";

test("resolves NightClaw config paths by default and with env overrides", () => {
  const home = "/home/tester";
  const defaults = resolvePaths({}, home, "/work");
  assert.equal(defaults.home, path.join(home, ".nightclaw"));
  assert.equal(defaults.configPath, path.join(home, ".nightclaw", "nightclaw.json"));
  assert.equal(defaults.loopStateDir, path.join(home, ".nightclaw", "nightclaw-loop"));
  assert.equal(defaults.legacyHome, path.join(home, ".openclaw"));

  const custom = resolvePaths(
    {
      NIGHTCLAW_HOME: "/srv/nightclaw-home",
      NIGHTCLAW_CONFIG_PATH: "/etc/nightclaw/custom.json",
      NIGHTCLAW_LOOP_STATE_DIR: "/var/lib/nightclaw-loop",
      NIGHTCLAW_GATEWAY_PORT: "19999",
      NIGHTCLAW_MODEL_BASE_URL: "http://127.0.0.1:7777/v1",
      NIGHTCLAW_MODEL: "qwen-test",
    },
    home,
    "/work",
  );
  assert.equal(custom.home, "/srv/nightclaw-home");
  assert.equal(custom.configPath, "/etc/nightclaw/custom.json");
  assert.equal(custom.loopStateDir, "/var/lib/nightclaw-loop");
  const config = normalizeConfig(
    {},
    {
      paths: custom,
      env: {
        NIGHTCLAW_GATEWAY_PORT: "19999",
        NIGHTCLAW_MODEL_BASE_URL: "http://127.0.0.1:7777/v1",
        NIGHTCLAW_MODEL: "qwen-test",
      },
      homedir: home,
      cwd: "/work",
    },
  );
  assert.equal(config.gateway.port, 19999);
  assert.equal(config.model.baseUrl, "http://127.0.0.1:7777/v1");
  assert.equal(config.model.model, "qwen-test");
  assert.equal(config.loop.workspaceDir, "/work");
  assert.equal(config.configPath, "/etc/nightclaw/custom.json");
});

test("first run copies legacy settings, memory files and loop state into ~/.nightclaw", async () => {
  const home = await makeTempDir();
  try {
    const legacy = path.join(home, ".openclaw");
    await fs.mkdir(path.join(legacy, "nightclaw-loop", "memory"), { recursive: true });
    await fs.writeFile(
      path.join(legacy, "openclaw.json"),
      JSON.stringify({
        gateway: { port: 19001, bind: "loopback" },
        agents: { defaults: { model: { primary: "local/qwen-coder" } } },
        models: {
          providers: {
            local: {
              baseUrl: "http://127.0.0.1:9999/v1",
              apiKey: "legacy-secret",
              models: [{ id: "qwen-coder" }],
            },
          },
        },
      }),
      "utf8",
    );
    await fs.writeFile(path.join(legacy, "nightclaw-loop", "memory-note.md"), "old memory note\n", "utf8");
    await fs.writeFile(path.join(legacy, "nightclaw-loop", "progress.md"), "old progress\n", "utf8");
    await fs.writeFile(path.join(legacy, "nightclaw-loop", "state.json"), JSON.stringify({ old: true }), "utf8");
    await fs.writeFile(path.join(legacy, "nightclaw-loop", "memory", "2026-12-24.md"), "daily note\n", "utf8");

    const env = { HOME: home };
    const loaded = await loadConfig({ env, homedir: home, cwd: home });
    assert.equal(loaded.migration.migrated, true);
    assert.equal(loaded.paths.home, path.join(home, HOME_DIR_NAME));
    assert.equal(loaded.paths.configPath, path.join(home, HOME_DIR_NAME, CONFIG_FILE_NAME));
    assert.equal(loaded.configExists, true);
    assert.equal(loaded.config.model.baseUrl, "http://127.0.0.1:9999/v1");
    assert.equal(loaded.config.model.apiKey, "legacy-secret");
    assert.equal(loaded.config.model.model, "qwen-coder");
    assert.equal(loaded.config.gateway.port, 19001);
    assert.equal(loaded.config.gateway.host, "127.0.0.1");

    const newHome = path.join(home, ".nightclaw");
    assert.equal(
      await fs.readFile(path.join(newHome, "nightclaw-loop", "memory-note.md"), "utf8"),
      "old memory note\n",
    );
    assert.equal(
      await fs.readFile(path.join(newHome, "nightclaw-loop", "progress.md"), "utf8"),
      "old progress\n",
    );
    assert.equal(
      await fs.readFile(path.join(newHome, "nightclaw-loop", "memory", "2026-12-24.md"), "utf8"),
      "daily note\n",
    );
    const names = await fs.readdir(newHome);
    assert.ok(names.includes("nightclaw.json"));
    assert.ok(!names.includes("openclaw.json"));
    // The legacy folder stays as a backup.
    assert.ok((await fs.stat(path.join(legacy, "openclaw.json"))).isFile());

    const second = await loadConfig({ env, homedir: home, cwd: home });
    assert.equal(second.migration.migrated, false);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("existing NightClaw config and files are never overwritten by migration", async () => {
  const home = await makeTempDir();
  try {
    const legacy = path.join(home, ".openclaw");
    const newHome = path.join(home, ".nightclaw");
    await fs.mkdir(path.join(legacy, "nightclaw-loop"), { recursive: true });
    await fs.mkdir(newHome, { recursive: true });
    await fs.writeFile(path.join(legacy, "openclaw.json"), JSON.stringify({ gateway: { port: 11111 } }), "utf8");
    await fs.writeFile(path.join(legacy, "nightclaw-loop", "memory-note.md"), "legacy note\n", "utf8");
    await fs.writeFile(path.join(legacy, "nightclaw-loop", "progress.md"), "legacy progress\n", "utf8");
    await fs.writeFile(
      path.join(newHome, "nightclaw.json"),
      JSON.stringify({ gateway: { port: 22222 } }),
      "utf8",
    );
    await fs.mkdir(path.join(newHome, "nightclaw-loop"), { recursive: true });
    await fs.writeFile(path.join(newHome, "nightclaw-loop", "progress.md"), "new progress\n", "utf8");

    const paths = resolvePaths({ NIGHTCLAW_HOME: newHome, NIGHTCLAW_LEGACY_HOME: legacy }, home, home);
    const result = await migrateLegacyData(paths);
    assert.equal(result.migrated, true);
    const loaded = await loadConfig({
      env: { NIGHTCLAW_HOME: newHome, NIGHTCLAW_LEGACY_HOME: legacy },
      homedir: home,
      cwd: home,
    });
    assert.equal(loaded.config.gateway.port, 22222);
    assert.equal(
      await fs.readFile(path.join(newHome, "nightclaw-loop", "memory-note.md"), "utf8"),
      "legacy note\n",
    );
    assert.equal(
      await fs.readFile(path.join(newHome, "nightclaw-loop", "progress.md"), "utf8"),
      "new progress\n",
    );
    assert.ok(!(await fs.readdir(newHome)).includes("openclaw.json"));
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("no legacy folder means no migration marker and defaults are used", async () => {
  const home = await makeTempDir();
  try {
    const loaded = await loadConfig({ env: { HOME: home }, homedir: home, cwd: home });
    assert.equal(loaded.migration.migrated, false);
    assert.equal(loaded.configExists, false);
    assert.equal(loaded.config.model.provider, "openai-compatible");
    assert.equal(loaded.config.loop.dailyHoursMin, 10);
    assert.equal(loaded.config.loop.dailyHoursMax, 13);
    assert.equal(loaded.config.loop.totalHoursGoal, 184);
    assert.equal(loaded.config.loop.workspaceDir, home);
    const loopPaths = createLoopPaths(loaded.paths.loopStateDir, loaded.config);
    assert.equal(loopPaths.memoryFile, path.join(home, ".nightclaw", "nightclaw-loop", "memory-note.md"));
    assert.equal(loopPaths.memoryDir, path.join(home, ".nightclaw", "nightclaw-loop", "memory"));
    assert.equal(loopPaths.stopFile, path.join(home, ".nightclaw", "nightclaw-loop", "STOP"));
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("normalizeConfig expands env refs, clamps values and redactConfig hides the API key", () => {
  const paths = resolvePaths({ NIGHTCLAW_HOME: "/tmp/nc-home" }, "/home/tester", "/work");
  const config = normalizeConfig(
    {
      model: { apiKey: "${MODEL_KEY}", model: "m1", baseUrl: "http://host/v1" },
      loop: { dailyHoursMin: 12, dailyHoursMax: 8, totalHoursGoal: 50, stopFile: "STOP" },
      gateway: { port: 70000 },
    },
    { paths, env: { MODEL_KEY: "expanded-key" }, homedir: "/home/tester", cwd: "/work" },
  );
  assert.equal(config.model.apiKey, "expanded-key");
  assert.equal(config.loop.dailyHoursMax, 12);
  assert.equal(config.loop.stopFile, "/work/STOP");
  assert.equal(config.gateway.port, 65535);
  const shown = redactConfig(config);
  assert.equal(shown.model.apiKey, "***");
  assert.equal(config.model.apiKey, "expanded-key");
});
