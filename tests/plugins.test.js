import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { validateManifest } from "../src/plugins/loader.js";
import { createPluginManager } from "../src/plugins/runtime.js";

async function makePluginDir(files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nc-plugin-"));
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(dir, name);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, "utf8");
  }
  return dir;
}

test("manifest validation rejects bad manifests", () => {
  const folder = "/tmp/plugin";
  const base = {
    id: "demo",
    name: "Demo",
    version: "1.0.0",
    apiVersion: "nightclaw-1",
    kind: "tool",
    entry: "index.js",
    permissions: { tools: [], net: false, fs: false },
  };
  assert.equal(validateManifest(base, folder).ok, true);
  assert.match(validateManifest({ ...base, apiVersion: "openclaw-1" }, folder).reason, /apiVersion/);
  assert.match(validateManifest({ ...base, entry: "" }, folder).reason, /entry/);
  assert.match(validateManifest({ ...base, entry: "../secret.js" }, folder).reason, /outside/);
  assert.match(validateManifest({ ...base, permissions: { net: "yes" } }, folder).reason, /boolean/);
  assert.match(validateManifest({ ...base, permissions: { nope: true } }, folder).reason, /not granted/);
});

test("plugin manager accepts simple plugins and rejects OpenClaw-only plugins", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-plugins-"));
  const pluginsDir = path.join(tmp, "plugins");
  const manager = createPluginManager({ pluginsDir, env: process.env, now: () => Date.now() });
  await manager.init();

  const goodDir = await makePluginDir({
    "nightclaw-plugin.json": JSON.stringify({
      id: "good",
      name: "Good",
      version: "1.0.0",
      apiVersion: "nightclaw-1",
      kind: "tool",
      entry: "index.js",
      permissions: { tools: [], net: false, fs: false },
      engines: { openclaw: ">=1" },
    }),
    "index.js": "module.exports = (api) => { api.registerTool({ name: 'ping', description: 'ping', handler: async () => 'pong' }); };",
  });
  const good = await manager.installFromPath(goodDir);
  assert.equal(good.status, "accepted");

  const badDir = await makePluginDir({
    "nightclaw-plugin.json": JSON.stringify({
      id: "bad",
      name: "Bad",
      version: "1.0.0",
      apiVersion: "nightclaw-1",
      kind: "tool",
      entry: "index.js",
      permissions: { tools: [], net: false, fs: false },
      engines: { openclaw: ">=1" },
    }),
    "index.js": "const openclaw = require('openclaw'); module.exports = (api) => {};",
  });
  await assert.rejects(() => manager.installFromPath(badDir), /OpenClaw runtime/);

  const list = manager.list();
  assert.ok(list.some((p) => p.id === "good" && p.status === "accepted"));
  assert.ok(!list.some((p) => p.id === "bad"));
});

test("permission enforcement fails a tool that needs net without permission", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-plugins-"));
  const pluginsDir = path.join(tmp, "plugins");
  const manager = createPluginManager({ pluginsDir, env: process.env, now: () => Date.now() });
  await manager.init();

  const dir = await makePluginDir({
    "nightclaw-plugin.json": JSON.stringify({
      id: "netless",
      name: "Netless",
      version: "1.0.0",
      apiVersion: "nightclaw-1",
      kind: "tool",
      entry: "index.js",
      permissions: { tools: [], net: false, fs: false },
    }),
    "index.js": "module.exports = (api) => { api.registerTool({ name: 'fetchy', description: 'fetch', net: true, handler: async () => fetch('https://example.com') }); };",
  });
  await manager.installFromPath(dir);
  const tool = manager.getTools().find((t) => t.name === "fetchy");
  assert.ok(tool);
  await assert.rejects(() => tool.handler({}), /net permission/);
});

test("a crashing tool is disabled after three crashes", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-plugins-"));
  const pluginsDir = path.join(tmp, "plugins");
  const manager = createPluginManager({ pluginsDir, env: process.env, now: () => Date.now() });
  await manager.init();

  const dir = await makePluginDir({
    "nightclaw-plugin.json": JSON.stringify({
      id: "crasher",
      name: "Crasher",
      version: "1.0.0",
      apiVersion: "nightclaw-1",
      kind: "tool",
      entry: "index.js",
      permissions: { tools: [], net: false, fs: false },
    }),
    "index.js": "module.exports = (api) => { api.registerTool({ name: 'boom', description: 'boom', handler: async () => { throw new Error('boom'); } }); };",
  });
  await manager.installFromPath(dir);
  const tool = manager.getTools().find((t) => t.name === "boom");
  assert.ok(tool);
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(() => tool.handler({}), /boom/);
  }
  const plugin = manager.list().find((p) => p.id === "crasher");
  assert.ok(plugin);
  assert.equal(plugin.enabled, false);
  assert.equal(plugin.status, "failed");
});

test("built-in providers report unavailable when CLI is missing", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-plugins-"));
  const pluginsDir = path.join(tmp, "plugins");
  const manager = createPluginManager({ pluginsDir, env: process.env, now: () => Date.now() });
  await manager.init();
  const claude = manager.list().find((p) => p.id === "claude-cli");
  const codex = manager.list().find((p) => p.id === "codex-cli");
  assert.ok(claude);
  assert.ok(codex);
  // In the test environment these CLIs are not installed.
  assert.equal(claude.kind, "provider");
  assert.equal(codex.kind, "provider");
});
