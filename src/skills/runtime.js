import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function sanitizeName(value) {
  const cleaned = String(value || "").trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned;
}

function parseFrontmatter(text) {
  const match = String(text || "").match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?/);
  if (!match) return { meta: {}, body: String(text || "") };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) {
      let value = kv[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      meta[kv[1]] = value;
    }
  }
  return { meta, body: String(text || "").slice(match[0].length) };
}

function firstNonHeadingLine(body) {
  for (const line of String(body || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("#")) continue;
    return trimmed;
  }
  return "";
}

function validateSkillMarkdown(text) {
  const parsed = parseFrontmatter(text);
  const name = String(parsed.meta.name || "").trim();
  let description = String(parsed.meta.description || "").trim();
  if (!description) description = firstNonHeadingLine(parsed.body);
  if (!name) return { ok: false, reason: "SKILL.md is missing a name in frontmatter", parsed };
  return { ok: true, reason: "", name, description, body: parsed.body.trim(), meta: parsed.meta };
}

async function readDirEntries(dir) {
  try { return await fs.readdir(dir, { withFileTypes: true }); } catch { return []; }
}

async function readTextIfExists(filePath) {
  try { return await fs.readFile(filePath, "utf8"); } catch { return null; }
}

async function findSkillMarkdown(root) {
  const direct = path.join(root, "SKILL.md");
  try { await fs.access(direct); return direct; } catch {}
  const skillsDir = path.join(root, "skills");
  for (const entry of await readDirEntries(skillsDir)) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(skillsDir, entry.name, "SKILL.md");
    try { await fs.access(candidate); return candidate; } catch {}
  }
  // shallow search
  for (const entry of await readDirEntries(root)) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(root, entry.name, "SKILL.md");
    try { await fs.access(candidate); return candidate; } catch {}
  }
  throw new Error("SKILL.md not found");
}

export function createSkillManager(options) {
  const skillsDir = options.skillsDir;
  const env = options.env || process.env;
  const now = options.now || Date.now;
  const homedir = options.homedir || os.homedir();
  const fetchImpl = options.fetchImpl || fetch;
  const skills = new Map();
  const indexFile = path.join(skillsDir, ".index.json");

  async function readIndex() {
    try { return JSON.parse(await fs.readFile(indexFile, "utf8")); } catch { return {}; }
  }

  async function writeIndex() {
    const data = {};
    for (const [name, skill] of skills) {
      data[name] = { origin: skill.origin, source: skill.source, enabled: skill.enabled, installedAt: skill.installedAt };
    }
    await fs.mkdir(skillsDir, { recursive: true });
    await fs.writeFile(indexFile, JSON.stringify(data, null, 2), "utf8");
  }

  async function loadInstalled() {
    skills.clear();
    const index = /** @type {any} */ (await readIndex());
    await fs.mkdir(skillsDir, { recursive: true });
    for (const entry of await readDirEntries(skillsDir)) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const skillFile = path.join(skillsDir, entry.name, "SKILL.md");
      const text = await readTextIfExists(skillFile);
      if (text === null) continue;
      const parsed = validateSkillMarkdown(text);
      if (!parsed.ok) continue;
      const meta = index[String(entry.name)] || index[String(parsed.name)] || {};
      skills.set(parsed.name, {
        name: parsed.name,
        description: parsed.description,
        body: parsed.body,
        origin: meta.origin || "local",
        source: meta.source || null,
        enabled: meta.enabled !== false,
        installedAt: meta.installedAt || now(),
        path: skillFile,
      });
    }
  }

  async function init() {
    await fs.mkdir(skillsDir, { recursive: true });
    await loadInstalled();
    await writeIndex();
  }

  function list() {
    return Array.from(skills.values()).map((skill) => ({
      name: skill.name,
      description: skill.description,
      origin: skill.origin,
      source: skill.source,
      enabled: skill.enabled,
      installedAt: skill.installedAt,
      path: skill.path,
      body: skill.body,
    }));
  }

  async function create(input) {
    const name = sanitizeName(input?.name || "");
    if (!name) throw new Error("name is required");
    if (skills.has(name)) throw new Error(`skill already exists: ${name}`);
    const description = String(input?.description || "").trim();
    if (!description) throw new Error("description is required");
    const body = String(input?.body || "").trim();
    const dir = path.join(skillsDir, name);
    await fs.mkdir(dir, { recursive: true });
    const content = `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
    await fs.writeFile(path.join(dir, "SKILL.md"), content, "utf8");
    skills.set(name, {
      name,
      description,
      body,
      origin: "manual",
      source: { type: "manual" },
      enabled: true,
      installedAt: now(),
      path: path.join(dir, "SKILL.md"),
    });
    await writeIndex();
    return skills.get(name);
  }

  /**
   * @param {string} sourcePath
   * @param {string} [origin]
   * @param {any} [source]
   */
  async function installLocal(sourcePath, origin = "local", source = null) {
    const resolved = path.resolve(sourcePath);
    const skillFile = await findSkillMarkdown(resolved);
    const text = await fs.readFile(skillFile, "utf8");
    const parsed = validateSkillMarkdown(text);
    if (!parsed.ok) throw new Error(parsed.reason);
    const name = String(parsed.name || "");
    if (!name) throw new Error(parsed.reason || "invalid SKILL.md");
    if (skills.has(name)) throw new Error(`skill already installed: ${name}`);
    const targetDir = path.join(skillsDir, name);
    await fs.mkdir(targetDir, { recursive: true });
    await fs.cp(path.dirname(skillFile), targetDir, { recursive: true, force: true });
    skills.set(name, {
      name,
      description: parsed.description,
      body: parsed.body,
      origin,
      source: source || { type: origin, path: resolved },
      enabled: true,
      installedAt: now(),
      path: path.join(targetDir, "SKILL.md"),
    });
    await writeIndex();
    return skills.get(name);
  }

  async function downloadGitHubRepo(repo, dest) {
    const refs = ["main", "master"];
    let lastError = null;
    for (const ref of refs) {
      const url = `https://github.com/${repo}/archive/refs/heads/${ref}.tar.gz`;
      try {
        const res = await fetchImpl(url);
        if (!res.ok) { lastError = new Error(`GitHub tarball ${res.status}`); continue; }
        const buffer = Buffer.from(await res.arrayBuffer());
        const tarball = path.join(dest, "repo.tar.gz");
        await fs.writeFile(tarball, buffer);
        await execFileAsync("tar", ["-xzf", tarball, "-C", dest]);
        const entries = await readDirEntries(dest);
        const extracted = entries.find((e) => e.isDirectory() && e.name.startsWith(repo.split("/").pop() || ""));
        return extracted ? path.join(dest, extracted.name) : dest;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }
    throw lastError || new Error("failed to download GitHub repo");
  }

  async function installSkillsSh(source) {
    const repo = String(source.repo || source.source || "").trim();
    const skill = String(source.skill || source.name || "").trim();
    if (!repo || !skill) throw new Error("repo and skill are required");
    // Resolve to GitHub and install from tarball, not the skills installer.
    return installGitHub({ repo, name: skill, origin: "skills.sh" });
  }

  async function installGitHub(source) {
    const repo = String(source.repo || "").trim();
    if (!repo) throw new Error("repo is required");
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-skill-gh-"));
    let root;
    try {
      root = await downloadGitHubRepo(repo, temp);
    } catch (error) {
      await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
      throw new Error(error instanceof Error ? error.message : String(error));
    }
    let skillFile;
    try {
      if (source.path) {
        skillFile = path.join(root, source.path);
        await fs.access(skillFile);
      } else if (source.name) {
        const all = await findAllSkillMarkdown(root);
        let found = null;
        for (const file of all) {
          const text = await readTextIfExists(file);
          const parsed = text ? validateSkillMarkdown(text) : { ok: false };
          if (parsed.ok && parsed.name === source.name) { found = file; break; }
        }
        if (!found && all.length) found = all[0];
        if (!found) throw new Error("SKILL.md not found");
        skillFile = found;
      } else {
        skillFile = await findSkillMarkdown(root);
      }
    } catch (error) {
      await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
      throw new Error(error instanceof Error ? error.message : String(error));
    }
    const parent = path.dirname(skillFile);
    const origin = source.origin || "github";
    const installed = await installLocal(parent, origin, { type: "github", repo, path: source.path || path.relative(root, skillFile) });
    const record = skills.get(installed.name);
    if (record) {
      record.origin = origin;
      record.source = { type: "github", repo, path: source.path || path.relative(root, skillFile) };
    }
    await writeIndex();
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    return skills.get(installed.name);
  }

  async function listPackSkills(source) {
    const repo = String(source.repo || source.source || source).trim();
    if (!repo) throw new Error("repo is required");
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "nc-skill-pack-"));
    try {
      const root = await downloadGitHubRepo(repo, temp);
      const files = await findAllSkillMarkdown(root);
      const results = [];
      for (const file of files) {
        const text = await readTextIfExists(file);
        const parsed = text ? validateSkillMarkdown(text) : { ok: false };
        if (!parsed.ok) continue;
        results.push({
          name: parsed.name,
          description: parsed.description,
          path: path.relative(root, file),
          folder: path.dirname(path.relative(root, file)),
        });
      }
      return { repo, root, skills: results, temp };
    } catch (error) {
      await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  async function findAllSkillMarkdown(root, depth = 0) {
    const results = [];
    if (depth > 4) return results;
    for (const entry of await readDirEntries(root)) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(root, entry.name);
      if (entry.isFile() && entry.name === "SKILL.md") results.push(full);
      else if (entry.isDirectory()) results.push(...(await findAllSkillMarkdown(full, depth + 1)));
    }
    return results;
  }

  async function install(source) {
    if (!source) throw new Error("source is required");
    if (typeof source === "string") {
      // detect
      if (source.startsWith("http")) {
        // treat as git url? clone
        return installLocal(source, "local", { type: "url", url: source });
      }
      try {
        await fs.access(source);
        return installLocal(source, "local", { type: "local", path: source });
      } catch {
        // maybe owner/repo
        return installGitHub({ repo: source });
      }
    }
    const type = source.type || source.source;
    if (type === "skills.sh" || type === "skillssh") return installSkillsSh(source);
    if (type === "github") return installGitHub(source);
    if (type === "local" || type === "folder" || type === "path" || source.path) {
      return installLocal(source.path || source.source, source.origin || "local", source);
    }
    if (type === "manual" || source.body) {
      return create(source);
    }
    throw new Error("unknown install source");
  }

  async function toggle(name, enabled) {
    const skill = skills.get(name);
    if (!skill) throw new Error(`unknown skill: ${name}`);
    skill.enabled = Boolean(enabled);
    await writeIndex();
    return skill;
  }

  async function remove(name) {
    const skill = skills.get(name);
    if (!skill) throw new Error(`unknown skill: ${name}`);
    skills.delete(name);
    await fs.rm(path.dirname(skill.path), { recursive: true, force: true }).catch(() => {});
    await writeIndex();
  }

  async function searchGitHub(query) {
    const results = [];
    const errors = [];
    const headers = { "Accept": "application/vnd.github+json", "User-Agent": "NightClaw" };
    const token = env.GITHUB_TOKEN || env.GH_TOKEN;
    if (token) headers.Authorization = `Bearer ${token}`;

    async function fetchSkill(repo, filePath) {
      try {
        const rawUrl = `https://raw.githubusercontent.com/${repo}/HEAD/${filePath}`;
        const res = await fetchImpl(rawUrl, { headers });
        if (!res.ok) return null;
        const text = await res.text();
        const parsed = validateSkillMarkdown(text);
        if (!parsed.ok) return null;
        return {
          name: parsed.name,
          description: parsed.description,
          source: "github",
          repo,
          path: filePath,
          url: `https://github.com/${repo}/blob/HEAD/${filePath}`,
          installs: null,
          installed: skills.has(parsed.name),
          installSource: { type: "github", repo, path: filePath, name: parsed.name },
        };
      } catch {
        return null;
      }
    }

    // topics
    for (const topic of ["agent-skills", "claude-skills"]) {
      try {
        const res = await fetchImpl(`https://api.github.com/search/repositories?q=topic:${topic}&sort=stars&per_page=8`, { headers });
        if (!res.ok) throw new Error(`GitHub ${res.status}`);
        const json = await res.json();
        for (const repo of json.items || []) {
          const skill = await fetchSkill(repo.full_name, "SKILL.md");
          if (skill) results.push(skill);
        }
      } catch (error) {
        errors.push(`GitHub topic ${topic}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    // code search
    if (query && query.trim()) {
      try {
        const q = encodeURIComponent(`${query} filename:SKILL.md`);
        const res = await fetchImpl(`https://api.github.com/search/code?q=${q}&per_page=10`, { headers });
        if (!res.ok) throw new Error(`GitHub ${res.status}`);
        const json = await res.json();
        for (const item of json.items || []) {
          const skill = await fetchSkill(item.repository.full_name, item.path);
          if (skill) results.push(skill);
        }
      } catch (error) {
        errors.push(`GitHub code search: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    // dedupe
    const seen = new Set();
    return {
      results: results.filter((r) => {
        const key = `${r.repo}:${r.name}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }),
      errors,
    };
  }

  async function searchSkillsSh(query) {
    const results = [];
    const q = query && query.trim() ? query.trim() : "skill";
    try {
      const { stdout } = await execFileAsync("npx", ["-y", "skills", "find", q], {
        env,
        timeout: 90000,
        maxBuffer: 1024 * 1024,
      });
      const lines = String(stdout || "").split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const m = lines[i].match(/^(\S+?)@(\S+)\s+([\d.,]+[KMB]?)\s+installs$/);
        if (!m) continue;
        const repo = m[1];
        const skill = m[2];
        const installs = m[3];
        let url = `https://skills.sh/${repo}/${skill}`;
        if (i + 1 < lines.length) {
          const um = lines[i + 1].match(/https:\/\/skills\.sh\/\S+/);
          if (um) url = um[0];
        }
        results.push({
          name: skill,
          description: "",
          source: "skills.sh",
          repo,
          installs,
          url,
          installed: skills.has(skill),
          installSource: { type: "skills.sh", repo, skill },
        });
      }
      return { results, errors: [] };
    } catch (error) {
      return { results: [], errors: [`skills.sh: ${error instanceof Error ? error.message : String(error)}`] };
    }
  }

  const searchCacheFile = path.join(skillsDir, ".search-cache.json");
  const searchCache = new Map();
  async function readSearchCache() {
    try { return JSON.parse(await fs.readFile(searchCacheFile, "utf8")); } catch { return {}; }
  }
  async function writeSearchCache(cache) {
    try { await fs.mkdir(skillsDir, { recursive: true }); await fs.writeFile(searchCacheFile, JSON.stringify(cache), "utf8"); } catch {}
  }
  const SEARCH_TTL = 10 * 60 * 1000;

  async function search(query) {
    const q = String(query || "").trim();
    const cacheKey = q.toLowerCase();
    const nowMs = now();
    // memory cache
    const mem = searchCache.get(cacheKey);
    if (mem && nowMs - mem.time < SEARCH_TTL) {
      return { results: mem.results, errors: mem.errors, cached: true };
    }
    // disk cache
    const disk = await readSearchCache();
    if (disk[cacheKey] && nowMs - disk[cacheKey].time < SEARCH_TTL) {
      searchCache.set(cacheKey, disk[cacheKey]);
      return { results: disk[cacheKey].results, errors: disk[cacheKey].errors, cached: true };
    }

    const allResults = [];
    const errors = [];

    const installedMatches = list().filter((skill) => {
      if (!q) return true;
      return skill.name.toLowerCase().includes(q.toLowerCase()) || skill.description.toLowerCase().includes(q.toLowerCase());
    });
    for (const skill of installedMatches) {
      allResults.push({
        name: skill.name,
        description: skill.description,
        source: "installed",
        origin: skill.origin,
        installed: true,
        installs: null,
        url: null,
        installSource: null,
      });
    }

    const [skillsSh, github] = await Promise.allSettled([searchSkillsSh(q), searchGitHub(q)]);
    if (skillsSh.status === "fulfilled") { allResults.push(...skillsSh.value.results); errors.push(...skillsSh.value.errors); }
    else errors.push(String(skillsSh.reason));
    if (github.status === "fulfilled") { allResults.push(...github.value.results); errors.push(...github.value.errors); }
    else errors.push(String(github.reason));

    const seen = new Set();
    const deduped = allResults.filter((r) => {
      const key = `${r.source}:${r.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    const entry = { time: nowMs, results: deduped, errors };
    searchCache.set(cacheKey, entry);
    disk[cacheKey] = entry;
    await writeSearchCache(disk);
    return { results: deduped, errors };
  }

  async function installPack(source, selected) {
    if (source && typeof source === "object" && (source.selected || source.skills)) {
      selected = source.selected || selected;
      source = source.source || source.repo || source.path || source;
    }
    const info = await listPackSkills(source);
    const selectedSet = Array.isArray(selected) ? new Set(selected) : null;
    const installed = [];
    try {
      for (const skill of info.skills) {
        if (selectedSet && !selectedSet.has(skill.name)) continue;
        const skillFile = path.join(info.root, skill.path);
        const parent = path.dirname(skillFile);
        const result = await installLocal(parent, "github", { type: "github", repo: info.repo, path: skill.path });
        const record = skills.get(result.name);
        if (record) {
          record.origin = "github";
          record.source = { type: "github", repo: info.repo, path: skill.path };
        }
        installed.push(skills.get(result.name));
      }
      await writeIndex();
    } finally {
      await fs.rm(info.temp, { recursive: true, force: true }).catch(() => {});
    }
    return installed;
  }

  async function readSkill(name) {
    const skill = skills.get(name);
    if (!skill) throw new Error(`unknown skill: ${name}`);
    const text = await readTextIfExists(skill.path);
    return text || skill.body;
  }

  return {
    init,
    list,
    create,
    install,
    installPack,
    installSelected: installPack,
    installPackSkills: installPack,
    listPackSkills,
    inspectPack: listPackSkills,
    listPack: listPackSkills,
    inspectSkillPack: listPackSkills,
    toggle,
    remove,
    search,
    readSkill,
    skillsDir,
  };
}
