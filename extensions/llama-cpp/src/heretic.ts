import type { LlamaCppHardware } from "./hardware.js";
import { LLAMA_CPP_MODEL_RECIPES } from "./model-catalog.js";

const GIB = 1024 ** 3;
const LOW_MEMORY_CEILING = 4.5 * GIB;
const HERETIC_MIN_AVAILABLE_MEMORY = 6 * GIB;
const HERETIC_MIN_FREE_DISK = 12 * GIB;

export type HereticPreflightResult =
  | { allowed: true; command: "python3"; args: string[] }
  | { allowed: false; code: string; reason: string };

export function preflightLocalHeretic(params: {
  hardware: LlamaCppHardware;
  ownerOptIn: boolean;
  pythonAvailable: boolean;
  baseModelUrl: string;
  outputPath: string;
  tempDir: string;
}): HereticPreflightResult {
  if (!params.ownerOptIn) {
    return {
      allowed: false,
      code: "owner-opt-in-required",
      reason: "Local Heretic needs explicit owner opt-in.",
    };
  }
  if (params.hardware.totalMemoryBytes <= LOW_MEMORY_CEILING) {
    return {
      allowed: false,
      code: "low-memory-host",
      reason:
        "Local Heretic never runs on a 4 GB machine. Use the ready-made uncensored GGUF entry instead.",
    };
  }
  if (params.hardware.availableMemoryBytes < HERETIC_MIN_AVAILABLE_MEMORY) {
    return {
      allowed: false,
      code: "insufficient-memory",
      reason: "Local Heretic needs at least 6 GiB available memory after headroom for the base model.",
    };
  }
  const freeDisk = Math.min(
    params.hardware.availableDiskBytes ?? 0,
    params.hardware.availableRuntimeDiskBytes ?? params.hardware.availableDiskBytes ?? 0,
  );
  if (freeDisk < HERETIC_MIN_FREE_DISK) {
    return {
      allowed: false,
      code: "insufficient-disk",
      reason: "Local Heretic needs at least 12 GiB free disk for the base model, output, and temp files.",
    };
  }
  if (!params.pythonAvailable) {
    return {
      allowed: false,
      code: "python-missing",
      reason: "Local Heretic needs Python 3 in an isolated tool folder.",
    };
  }
  const allowedUrls = new Set(
    LLAMA_CPP_MODEL_RECIPES.map((recipe) => recipe.artifact.url),
  );
  if (!allowedUrls.has(params.baseModelUrl)) {
    return {
      allowed: false,
      code: "uncatalogued-download",
      reason: "Local Heretic may download only pinned catalog artifacts.",
    };
  }
  if (
    !params.outputPath.trim() ||
    !params.tempDir.trim() ||
    params.outputPath.includes("\0") ||
    params.tempDir.includes("\0")
  ) {
    return {
      allowed: false,
      code: "invalid-paths",
      reason: "Local Heretic needs an output path and an isolated temporary directory.",
    };
  }
  return {
    allowed: true,
    command: "python3",
    args: [
      "-I",
      "-m",
      "heretic",
      "--base-model",
      params.baseModelUrl,
      "--output",
      params.outputPath,
      "--tmp-dir",
      params.tempDir,
    ],
  };
}
