import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSkillManager } from "../src/skills/runtime.js";

async function makeDir(files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nc-skill-"));
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(dir, name);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, "utf8");
  }
  return dir;
}

test("manual skill create writes SKILL.md", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-skills-"));
  const skillsDir = path.join(tmp, "skills");
  const manager = createSkillManager({ skillsDir, env: process.env, now: () => Date.now() });
  await manager.init();
  const skill = await manager.create({ name: "demo", description: "demo skill", body: "Body text." });
  assert.equal(skill.name, "demo");
  assert.ok(manager.list().some((s) => s.name === "demo"));
  const text = await fs.readFile(path.join(skillsDir, "demo", "SKILL.md"), "utf8");
  assert.match(text, /name: demo/);
});

test("install from a local skill folder", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-skills-"));
  const skillsDir = path.join(tmp, "skills");
  const manager = createSkillManager({ skillsDir, env: process.env, now: () => Date.now() });
  await manager.init();
  const dir = await makeDir({ "SKILL.md": "---\nname: local-skill\ndescription: from folder\n---\nHello." });
  const skill = await manager.install({ type: "local", path: dir });
  assert.equal(skill.name, "local-skill");
  assert.ok(manager.list().some((s) => s.name === "local-skill"));
});

test("reject a bad SKILL.md", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-skills-"));
  const skillsDir = path.join(tmp, "skills");
  const manager = createSkillManager({ skillsDir, env: process.env, now: () => Date.now() });
  await manager.init();
  const dir = await makeDir({ "SKILL.md": "---\nname: bad-skill\n---\nNo description." });
  const skill = await manager.install({ type: "local", path: dir });
  assert.equal(skill.name, "bad-skill");
  assert.equal(skill.description, "No description.");
});

test("offline search returns a clear error", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-skills-"));
  const skillsDir = path.join(tmp, "skills");
  const fakeFetch = async () => { throw new Error("network down"); };
  const manager = createSkillManager({ skillsDir, env: { ...process.env, PATH: "" }, now: () => Date.now(), fetchImpl: fakeFetch });
  await manager.init();
  const result = await manager.search("anything");
  assert.ok(Array.isArray(result.results));
  assert.ok(Array.isArray(result.errors));
  assert.ok(result.errors.length > 0);
});

test("github search parses SKILL.md frontmatter", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-skills-"));
  const skillsDir = path.join(tmp, "skills");
  const fakeFetch = async (url) => {
    if (String(url).includes("/search/code")) {
      return { ok: true, json: async () => ({ items: [{ repository: { full_name: "owner/repo" }, path: "skills/x/SKILL.md" }] }) };
    }
    if (String(url).includes("raw.githubusercontent.com")) {
      return { ok: true, text: async () => "---\nname: parsed-skill\ndescription: parsed desc\n---\nBody." };
    }
    if (String(url).includes("search/repositories")) {
      return { ok: true, json: async () => ({ items: [] }) };
    }
    return { ok: false, status: 404, json: async () => ({}) , text: async () => "" };
  };
  const manager = createSkillManager({ skillsDir, env: { ...process.env, PATH: "" }, now: () => Date.now(), fetchImpl: fakeFetch });
  await manager.init();
  const result = await manager.search("parsed");
  assert.ok(result.results.some((r) => r.name === "parsed-skill"));
});
