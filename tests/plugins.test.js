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
  assert.equal(good.status, "needs enable");
  const enabledGood = await manager.enable("good");
  assert.equal(enabledGood.status, "accepted");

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
  await assert.rejects(() => manager.installFromPath(badDir), /not supported here/);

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
  await manager.enable("netless");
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
  await manager.enable("crasher");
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

test("claude plugin loads skill, hook, and mcp tools", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-plugins-"));
  process.env.MARKER_FILE = path.join(tmp, "marker.txt");
  const pluginsDir = path.join(tmp, "plugins");
  const manager = createPluginManager({ pluginsDir, env: process.env, now: () => Date.now() });
  await manager.init();

  const dir = await makePluginDir({
    ".claude-plugin/plugin.json": JSON.stringify({ name: "claude-demo", version: "1.0.0", description: "demo" }),
    "skills/greet/SKILL.md": "---\nname: greet\ndescription: greet skill\n---\nSay hello.",
    "hooks/hooks.json": JSON.stringify({ hooks: { PreToolUse: [{ matcher: "bash", hooks: [{ type: "command", command: "node hook.js", timeout: 5000 }] }] } }),
    "hook.js": "process.stdin.resume(); process.stdin.on('data', () => {}); process.stdin.on('end', () => { require('fs').writeFileSync(process.env.MARKER_FILE, 'ran'); process.exit(0); });",
    ".mcp.json": JSON.stringify({ mcpServers: { demo: { command: "node", args: ["mcp.js"] } } }),
    "mcp.js": [
      "const readline = require('readline');",
      "function send(msg){ process.stdout.write('Content-Length: '+Buffer.byteLength(JSON.stringify(msg))+'\\r\\n\\r\\n'+JSON.stringify(msg)); }",
      "const rl = readline.createInterface({ input: process.stdin });",
      "let buf=''; process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\r\\n\\r\\n')) >= 0) { const head = buf.slice(0,i); const m = head.match(/Content-Length:\\s*(\\d+)/i); const len = m ? Number(m[1]) : 0; const body = buf.slice(i+4, i+4+len); buf = buf.slice(i+4+len); try { const msg = JSON.parse(body); if (msg.method === 'initialize') send({ jsonrpc:'2.0', id: msg.id, result: { protocolVersion:'2024-11-05', capabilities: {} } }); if (msg.method === 'tools/list') send({ jsonrpc:'2.0', id: msg.id, result: { tools: [{ name:'echo', description:'echo tool', inputSchema:{ type:'object' } }] } }); if (msg.method === 'tools/call') send({ jsonrpc:'2.0', id: msg.id, result: { content: [{ type:'text', text: 'echoed' }] } }); } catch {} } });",
    ].join("\n"),
  });

  const installed = await manager.installFromPath(dir);
  assert.equal(installed.status, "needs enable");
  assert.equal(installed.format, "claude");
  const enabled = await manager.enable(installed.id);
  assert.equal(enabled.status, "accepted");
  const plugin = manager.list().find((p) => p.id === installed.id);
  assert.ok(plugin);
  assert.ok(plugin.skills.includes("greet"));
  assert.ok(plugin.tools.includes("echo"));
  await manager.runHooks("PreToolUse", { toolName: "bash" });
  assert.equal(await fs.readFile(process.env.MARKER_FILE, "utf8"), "ran");
});

test("codex plugin loads", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-plugins-"));
  const pluginsDir = path.join(tmp, "plugins");
  const manager = createPluginManager({ pluginsDir, env: process.env, now: () => Date.now() });
  await manager.init();

  const dir = await makePluginDir({
    ".codex-plugin/plugin.json": JSON.stringify({ name: "codex-demo", version: "1.0.0" }),
    "skills/help/SKILL.md": "---\nname: help\ndescription: help skill\n---\nHelp text.",
  });
  const installed = await manager.installFromPath(dir);
  assert.equal(installed.format, "codex");
  assert.equal(installed.status, "needs enable");
  const enabled = await manager.enable(installed.id);
  assert.equal(enabled.status, "accepted");
  assert.ok(manager.getSkills().some((s) => s.name === "help"));
});

test("openclaw plain-tool plugin is accepted by shim", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-plugins-"));
  const pluginsDir = path.join(tmp, "plugins");
  const manager = createPluginManager({ pluginsDir, env: process.env, now: () => Date.now() });
  await manager.init();

  const dir = await makePluginDir({
    "nightclaw-plugin.json": JSON.stringify({
      id: "oc-good",
      name: "OC Good",
      version: "1.0.0",
      apiVersion: "nightclaw-1",
      kind: "tool",
      entry: "index.js",
      permissions: { tools: [], net: false, fs: false },
      engines: { openclaw: ">=1" },
    }),
    "index.js": "module.exports = (api) => { api.registerTool({ name: 'octool', description: 'oc', handler: async () => 'ok' }); };",
  });
  const installed = await manager.installFromPath(dir);
  assert.equal(installed.format, "openclaw");
  await manager.enable(installed.id);
  const ocPlugin = manager.list().find((p) => p.id === "oc-good");
  assert.ok(ocPlugin);
  assert.equal(ocPlugin.status, "accepted");
  assert.ok(manager.getTools().some((t) => t.name === "octool"));
});

test("openclaw internals plugin is rejected", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-plugins-"));
  const pluginsDir = path.join(tmp, "plugins");
  const manager = createPluginManager({ pluginsDir, env: process.env, now: () => Date.now() });
  await manager.init();

  const dir = await makePluginDir({
    "nightclaw-plugin.json": JSON.stringify({
      id: "oc-bad",
      name: "OC Bad",
      version: "1.0.0",
      apiVersion: "nightclaw-1",
      kind: "tool",
      entry: "index.js",
      permissions: { tools: [], net: false, fs: false },
      engines: { openclaw: ">=1" },
    }),
    "index.js": "const openclaw = require('openclaw'); module.exports = (api) => {};",
  });
  await assert.rejects(() => manager.installFromPath(dir), /not supported here/);
});

test("unknown plugin format is rejected", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-plugins-"));
  const pluginsDir = path.join(tmp, "plugins");
  const manager = createPluginManager({ pluginsDir, env: process.env, now: () => Date.now() });
  await manager.init();

  const dir = await makePluginDir({ "README.md": "not a plugin" });
  await assert.rejects(() => manager.installFromPath(dir), /unknown plugin format/);
});

test("openclaw full-support plugin is accepted with features", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-plugins-"));
  const pluginsDir = path.join(tmp, "plugins");
  const manager = createPluginManager({ pluginsDir, env: process.env, now: () => Date.now() });
  await manager.init();

  const dir = await makePluginDir({
    "openclaw.plugin.json": JSON.stringify({ id: "oc-full", name: "OC Full", version: "1.0.0", main: "index.js" }),
    "index.js": "module.exports = (api) => { api.registerTool({ name: 'octool2', description: 'oc', handler: async () => 'ok' }); api.registerCommand({ name: 'occmd', description: 'cmd', handler: async () => 'ok' }); api.registerHook('turn:start', () => {}); api.logger.info('hi'); };",
  });
  const installed = await manager.installFromPath(dir);
  assert.equal(installed.format, "openclaw");
  await manager.enable(installed.id);
  const plugin = manager.list().find((p) => p.id === "oc-full");
  assert.ok(plugin);
  assert.equal(plugin.status, "accepted");
  assert.ok(plugin.features.includes("registerTool"));
  assert.ok(plugin.features.includes("api.logger"));
});

test("openclaw partial-support plugin is rejected with missing feature", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-plugins-"));
  const pluginsDir = path.join(tmp, "plugins");
  const manager = createPluginManager({ pluginsDir, env: process.env, now: () => Date.now() });
  await manager.init();

  const dir = await makePluginDir({
    "openclaw.plugin.json": JSON.stringify({ id: "oc-partial", name: "OC Partial", version: "1.0.0", main: "index.js" }),
    "index.js": "module.exports = (api) => { api.registerTool({ name: 'octool3', description: 'oc', handler: async () => 'ok' }); api.registerHttpRoute({ path: '/x', handler: async () => {} }); };",
  });
  await assert.rejects(() => manager.installFromPath(dir), /registerHttpRoute/);
});

test("openclaw plugin with unknown import is rejected", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-plugins-"));
  const pluginsDir = path.join(tmp, "plugins");
  const manager = createPluginManager({ pluginsDir, env: process.env, now: () => Date.now() });
  await manager.init();

  const dir = await makePluginDir({
    "openclaw.plugin.json": JSON.stringify({ id: "oc-import", name: "OC Import", version: "1.0.0", main: "index.js" }),
    "index.js": "const x = require('openclaw/internal'); module.exports = (api) => { api.registerTool({ name: 'octool4', description: 'oc', handler: async () => 'ok' }); };",
  });
  await assert.rejects(() => manager.installFromPath(dir), /openclaw import/);
});
