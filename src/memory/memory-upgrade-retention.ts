import fs from "node:fs/promises";
import path from "node:path";

export type MemoryUpgradeRetentionOptions = {
  workspaceDir: string;
  previousDirs?: string[];
  memoryDirName?: string;
  preserveExisting?: boolean;
};

export function resolveMemoryStoreDir(workspaceDir: string, memoryDirName = "memory"): string {
  return path.join(workspaceDir, memoryDirName);
}

const MEMORY_FILE_NAMES = ["MEMORY.md", "memory.md", "progress.md"];

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function copyFileIfMissing(source: string, target: string, preserveExisting = true): Promise<boolean> {
  if (!(await pathExists(source))) return false;
  if (preserveExisting && (await pathExists(target))) return false;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(source, target);
  return true;
}

async function copyDirIfMissing(sourceDir: string, targetDir: string, preserveExisting = true): Promise<string[]> {
  const copied: string[] = [];
  if (!(await pathExists(sourceDir))) return copied;
  await fs.mkdir(targetDir, { recursive: true });
  let entries: string[] = [];
  try {
    entries = await fs.readdir(sourceDir);
  } catch {
    return copied;
  }
  for (const name of entries) {
    const src = path.join(sourceDir, name);
    const dst = path.join(targetDir, name);
    const stat = await fs.stat(src).catch(() => null);
    if (!stat) continue;
    if (stat.isDirectory()) {
      const nested = await copyDirIfMissing(src, dst, preserveExisting);
      copied.push(...nested.map((n) => path.join(name, n)));
    } else if (stat.isFile()) {
      if (preserveExisting && (await pathExists(dst))) continue;
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.copyFile(src, dst);
      copied.push(name);
    }
  }
  return copied;
}

// Backfill memory from previous install locations into the current store.
// Never overwrites or deletes existing memory files.
export async function backfillMemoryStore(options: MemoryUpgradeRetentionOptions): Promise<{
  copiedFiles: string[];
  preserved: boolean;
}> {
  const memoryDirName = options.memoryDirName ?? "memory";
  const currentStore = resolveMemoryStoreDir(options.workspaceDir, memoryDirName);
  const preserveExisting = options.preserveExisting !== false;
  await fs.mkdir(currentStore, { recursive: true });

  const copiedFiles: string[] = [];
  const previousDirs = options.previousDirs ?? [];
  for (const previous of previousDirs) {
    const prevStore = resolveMemoryStoreDir(previous, memoryDirName);
    const copied = await copyDirIfMissing(prevStore, currentStore, preserveExisting);
    copiedFiles.push(...copied);
    // also root-level memory files
    for (const name of MEMORY_FILE_NAMES) {
      const src = path.join(previous, name);
      const dst = path.join(options.workspaceDir, name);
      const did = await copyFileIfMissing(src, dst, preserveExisting);
      if (did) copiedFiles.push(name);
    }
  }
  // backfill root-level memory files from current store siblings if missing
  for (const name of MEMORY_FILE_NAMES) {
    const src = path.join(currentStore, name);
    const dst = path.join(options.workspaceDir, name);
    const did = await copyFileIfMissing(src, dst, preserveExisting);
    if (did) copiedFiles.push(path.join(memoryDirName, name));
  }
  return { copiedFiles, preserved: true };
}

// Ensure memory survives an upgrade: merge old store into new without overwriting.
export async function ensureMemorySurvivesUpgrade(options: MemoryUpgradeRetentionOptions): Promise<{
  currentStore: string;
  copiedFiles: string[];
}> {
  const currentStore = resolveMemoryStoreDir(options.workspaceDir, options.memoryDirName);
  await fs.mkdir(currentStore, { recursive: true });
  const { copiedFiles } = await backfillMemoryStore(options);
  return { currentStore, copiedFiles };
}

// Load all memory text state from the store (never mutates).
export async function loadMemoryState(workspaceDir: string, memoryDirName = "memory"): Promise<Record<string, string>> {
  const store = resolveMemoryStoreDir(workspaceDir, memoryDirName);
  const result: Record<string, string> = {};
  try {
    const entries = await fs.readdir(store, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const full = path.join(store, entry.name);
      try {
        result[entry.name] = await fs.readFile(full, "utf8");
      } catch {
        // skip unreadable
      }
    }
  } catch {
    // store missing
  }
  // root-level memory files
  for (const name of MEMORY_FILE_NAMES) {
    const full = path.join(workspaceDir, name);
    try {
      result[name] = await fs.readFile(full, "utf8");
    } catch {
      // skip
    }
  }
  return result;
}
