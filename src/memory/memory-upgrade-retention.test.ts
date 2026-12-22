import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  backfillMemoryStore,
  ensureMemorySurvivesUpgrade,
  loadMemoryState,
  resolveMemoryStoreDir,
} from "./memory-upgrade-retention.js";

let tmp: string;
afterEach(async () => {
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
});

describe("memory upgrade retention", () => {
  it("backfills old memory without overwriting existing", async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "mem-"));
    const oldDir = path.join(tmp, "old");
    const newDir = path.join(tmp, "new");
    await fs.mkdir(path.join(oldDir, "memory"), { recursive: true });
    await fs.writeFile(path.join(oldDir, "memory", "progress.md"), "old progress", "utf8");
    await fs.writeFile(path.join(oldDir, "MEMORY.md"), "old memory", "utf8");

    await fs.mkdir(path.join(newDir, "memory"), { recursive: true });
    await fs.writeFile(path.join(newDir, "memory", "progress.md"), "new progress", "utf8");

    const res = await ensureMemorySurvivesUpgrade({
      workspaceDir: newDir,
      previousDirs: [oldDir],
    });
    expect(res.copiedFiles).not.toContain("progress.md");

    const state = await loadMemoryState(newDir);
    expect(state["progress.md"]).toBe("new progress");
    // old MEMORY.md should be copied
    expect(await fs.readFile(path.join(newDir, "MEMORY.md"), "utf8")).toBe("old memory");
  });

  it("survives repeated upgrade (idempotent, no wipe)", async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "mem2-"));
    const dir = path.join(tmp, "ws");
    await fs.mkdir(path.join(dir, "memory"), { recursive: true });
    await fs.writeFile(path.join(dir, "memory", "progress.md"), "note 1", "utf8");
    await ensureMemorySurvivesUpgrade({ workspaceDir: dir, previousDirs: [] });
    await ensureMemorySurvivesUpgrade({ workspaceDir: dir, previousDirs: [] });
    const state = await loadMemoryState(dir);
    expect(state["progress.md"]).toBe("note 1");
  });
});