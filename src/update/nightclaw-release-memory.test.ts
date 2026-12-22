import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadMemoryState, resolveMemoryStoreDir } from "../memory/memory-upgrade-retention.js";
import { atomicSwitchCurrent, publishNightclawRelease, stageNightclawRelease } from "./nightclaw-release.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function tempInstall() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nightclaw-memrelease-"));
  roots.push(root);
  const build = path.join(root, "build-new");
  await fs.mkdir(build, { recursive: true });
  await fs.writeFile(path.join(build, "server.js"), "console.log('new');\n");
  const oldBuild = path.join(root, "build-old");
  await fs.mkdir(oldBuild, { recursive: true });
  await fs.writeFile(path.join(oldBuild, "server.js"), "console.log('old');\n");
  const installRoot = path.join(root, "install");
  return { root, installRoot, build, oldBuild };
}

describe("nightclaw release keeps memory on upgrade", () => {
  it("retains all old memory entries and backfills without wiping newer ones", async () => {
    const { root, installRoot, build, oldBuild } = await tempInstall();

    // old memory store (previous install)
    const oldMemoryWorkspace = path.join(root, "old-workspace");
    const oldStore = resolveMemoryStoreDir(oldMemoryWorkspace);
    await fs.mkdir(oldStore, { recursive: true });
    await fs.writeFile(path.join(oldStore, "old-entry.md"), "old content", "utf8");
    await fs.writeFile(path.join(oldMemoryWorkspace, "MEMORY.md"), "old memory", "utf8");
    await fs.writeFile(path.join(oldStore, "progress.md"), "old progress", "utf8");

    // new memory store (current install) with a newer entry and progress note
    const newMemoryWorkspace = path.join(root, "new-workspace");
    const newStore = resolveMemoryStoreDir(newMemoryWorkspace);
    await fs.mkdir(newStore, { recursive: true });
    await fs.writeFile(path.join(newStore, "new-entry.md"), "new content", "utf8");
    await fs.writeFile(path.join(newStore, "progress.md"), "new progress", "utf8");

    // stage + switch an old release first
    await stageNightclawRelease({ installRoot, buildDir: oldBuild, releaseId: "r1" });
    await atomicSwitchCurrent(installRoot, "r1");

    const beforeFiles = await fs.readdir(newStore);

    const result = await publishNightclawRelease({
      installRoot,
      buildDir: build,
      releaseId: "r2",
      livePort: 18789,
      healthCheck: async () => ({ ok: true }),
      supervisor: { restart: async () => {} },
      memoryWorkspaceDir: newMemoryWorkspace,
      previousMemoryDirs: [oldMemoryWorkspace],
      now: 7_000,
    });

    expect(result.ok).toBe(true);

    // memory dir must still exist on disk
    const stat = await fs.stat(newStore);
    expect(stat.isDirectory()).toBe(true);

    // load through normal loader
    const state = await loadMemoryState(newMemoryWorkspace);

    // old entry backfilled, unchanged
    expect(state["old-entry.md"]).toBe("old content");
    expect(await fs.readFile(path.join(newStore, "old-entry.md"), "utf8")).toBe("old content");

    // newer entry preserved (not wiped)
    expect(state["new-entry.md"]).toBe("new content");
    expect(await fs.readFile(path.join(newStore, "new-entry.md"), "utf8")).toBe("new content");

    // progress note intact (newer wins, not overwritten by old)
    expect(state["progress.md"]).toBe("new progress");
    expect(await fs.readFile(path.join(newStore, "progress.md"), "utf8")).toBe("new progress");

    // root-level MEMORY.md backfilled from old
    expect(await fs.readFile(path.join(newMemoryWorkspace, "MEMORY.md"), "utf8")).toBe("old memory");

    // no files deleted: original new files still present
    const afterFiles = await fs.readdir(newStore);
    for (const f of beforeFiles) {
      expect(afterFiles).toContain(f);
    }

    // ensure the memory store dir path is the one checked
    expect(resolveMemoryStoreDir(newMemoryWorkspace)).toBe(newStore);
  });
});
