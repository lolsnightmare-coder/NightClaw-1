import type { LlamaCppHardware } from "./hardware.js";
import { LLAMA_CPP_MODEL_RECIPES } from "./model-catalog.js";

const GIB = 1024 ** 3;
const LOW_MEMORY_CEILING = 4.5 * GIB;
const HERETIC_MIN_AVAILABLE_MEMORY = 6 * GIB;
const HERETIC_MIN_FREE_DISK = 12 * GIB;

export type HereticPreflightResult =
  | { allowed: true; command: string; args: string[] }
  | { allowed: false; code: string; reason: string };

export type HereticProgress = {
  trial: number;
  total: number;
  percent: number;
};

export function parseHereticProgress(line: string): HereticProgress | null {
  const match = line.match(/Running trial\s+(\d+)\s+of\s+(\d+)/i);
  if (!match) return null;
  const trial = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isFinite(trial) || !Number.isFinite(total) || total <= 0) return null;
  return { trial, total, percent: Math.round((trial / total) * 100) };
}

export function checkHereticAvailable(hereticAvailable: boolean): { ok: boolean; reason?: string } {
  if (!hereticAvailable) {
    return { ok: false, reason: "Heretic is not installed. Install heretic-llm (pip install heretic-llm) and ensure 'heretic' is on PATH." };
  }
  return { ok: true };
}

export function preflightLocalHeretic(params: {
  hardware: LlamaCppHardware;
  ownerOptIn: boolean;
  pythonAvailable: boolean;
  hereticAvailable: boolean;
  baseModelUrl: string;
  outputPath: string;
  tempDir: string;
  nTrials?: number;
  refusalLayers?: number | "auto";
}): HereticPreflightResult {
  if (!params.ownerOptIn) {
    return { allowed: false, code: "owner-opt-in-required", reason: "Local Heretic needs explicit owner opt-in." };
  }
  if (params.hardware.totalMemoryBytes <= LOW_MEMORY_CEILING) {
    return { allowed: false, code: "low-memory-host", reason: "Local Heretic never runs on a 4 GB machine. Use the ready-made uncensored GGUF entry instead." };
  }
  if (params.hardware.availableMemoryBytes < HERETIC_MIN_AVAILABLE_MEMORY) {
    return { allowed: false, code: "insufficient-memory", reason: "Local Heretic needs at least 6 GiB available memory after headroom for the base model." };
  }
  const freeDisk = Math.min(
    params.hardware.availableDiskBytes ?? 0,
    params.hardware.availableRuntimeDiskBytes ?? params.hardware.availableDiskBytes ?? 0,
  );
  if (freeDisk < HERETIC_MIN_FREE_DISK) {
    return { allowed: false, code: "insufficient-disk", reason: "Local Heretic needs at least 12 GiB free disk for the base model, output, and temp files." };
  }
  if (!params.pythonAvailable) {
    return { allowed: false, code: "python-missing", reason: "Local Heretic needs Python 3 in an isolated tool folder." };
  }
  const avail = checkHereticAvailable(params.hereticAvailable);
  if (!avail.ok) {
    return { allowed: false, code: "heretic-missing", reason: avail.reason ?? "Heretic missing." };
  }
  const allowedUrls = new Set(LLAMA_CPP_MODEL_RECIPES.map((recipe) => recipe.artifact.url));
  if (!allowedUrls.has(params.baseModelUrl)) {
    return { allowed: false, code: "uncatalogued-download", reason: "Local Heretic may download only pinned catalog artifacts." };
  }
  if (
    !params.outputPath.trim() ||
    !params.tempDir.trim() ||
    params.outputPath.includes("\0") ||
    params.tempDir.includes("\0")
  ) {
    return { allowed: false, code: "invalid-paths", reason: "Local Heretic needs an output path and an isolated temporary directory." };
  }
  const command = "heretic";
  const args = ["--model", params.baseModelUrl, "--save-directory", params.outputPath];
  if (typeof params.nTrials === "number" && params.nTrials > 0) {
    args.push("--n-trials", String(params.nTrials));
  }
  // Heretic auto-determines refusal directions; refusalLayers is recorded for callers.
  void params.refusalLayers;
  return { allowed: true, command, args };
}

export function buildHereticCommand(params: {
  model: string;
  saveDirectory: string;
  nTrials?: number;
  hereticBin?: string;
}): { command: string; args: string[] } {
  const command = params.hereticBin ?? "heretic";
  const args = ["--model", params.model, "--save-directory", params.saveDirectory];
  if (typeof params.nTrials === "number" && params.nTrials > 0) {
    args.push("--n-trials", String(params.nTrials));
  }
  return { command, args };
}
