import fs from "node:fs";
import path from "node:path";
import { getNightclawResourceGuard } from "openclaw/plugin-sdk/nightclaw-runtime";
import type { LlamaCppHardware } from "./hardware.js";
import { preflightLocalHeretic, parseHereticProgress } from "./heretic.js";

export type LocalHereticRunResult =
  | { ok: true; outputPath: string; bytes: number; command: string; args: string[]; progress: Array<{ trial: number; total: number; percent: number }> }
  | { ok: false; code: string; reason: string; keptOldModel: true };

export async function runLocalHeretic(params: {
  hardware: LlamaCppHardware;
  ownerOptIn: boolean;
  pythonAvailable: boolean;
  hereticAvailable: boolean;
  baseModelUrl: string;
  outputPath: string;
  tempDir: string;
  nTrials?: number;
  refusalLayers?: number | "auto";
  signal?: AbortSignal;
  onProgress?: (progress: { trial: number; total: number; percent: number }, line: string) => void;
  execFileNoShell: (
    command: string,
    args: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal },
  ) => Promise<{ stdout: string; stderr: string }>;
  verifyOutput?: (outputPath: string) => Promise<{ ok: boolean; reason?: string }>;
}): Promise<LocalHereticRunResult> {
  const preflight = preflightLocalHeretic({
    hardware: params.hardware,
    ownerOptIn: params.ownerOptIn,
    pythonAvailable: params.pythonAvailable,
    hereticAvailable: params.hereticAvailable,
    baseModelUrl: params.baseModelUrl,
    outputPath: params.outputPath,
    tempDir: params.tempDir,
    nTrials: params.nTrials,
    refusalLayers: params.refusalLayers,
  });
  if (!preflight.allowed) {
    return { ok: false, code: preflight.code, reason: preflight.reason, keptOldModel: true };
  }
  const outputDir = path.dirname(params.outputPath);
  await fs.promises.mkdir(outputDir, { recursive: true, mode: 0o700 });
  await fs.promises.mkdir(params.tempDir, { recursive: true, mode: 0o700 });
  const progress: Array<{ trial: number; total: number; percent: number }> = [];
  try {
    if (params.signal?.aborted) throw new Error("Heretic job cancelled.");
    const result = await getNightclawResourceGuard().runHeavyJob({ kind: "heretic", priority: "owner" }, async () => {
      return await params.execFileNoShell(preflight.command, preflight.args, {
        cwd: params.tempDir,
        env: { PATH: process.env.PATH ?? "" },
        signal: params.signal,
      });
    });
    for (const line of (result.stdout + "\n" + result.stderr).split(/\r?\n/)) {
      const parsed = parseHereticProgress(line);
      if (parsed) {
        progress.push(parsed);
        params.onProgress?.(parsed, line);
      }
    }
    const stat = await fs.promises.stat(params.outputPath);
    if (!stat.isFile() || stat.size === 0) {
      throw new Error("Heretic did not write a usable model file");
    }
    const verify = params.verifyOutput ? await params.verifyOutput(params.outputPath) : { ok: true };
    if (!verify.ok) {
      throw new Error(verify.reason ?? "Heretic output failed verification");
    }
    return {
      ok: true,
      outputPath: params.outputPath,
      bytes: stat.size,
      command: preflight.command,
      args: preflight.args,
      progress,
    };
  } catch (error) {
    await fs.promises.rm(params.outputPath, { force: true }).catch(() => undefined);
    await fs.promises.rm(params.tempDir, { recursive: true, force: true }).catch(() => undefined);
    return {
      ok: false,
      code: params.signal?.aborted ? "cancelled" : "heretic-failed",
      reason: error instanceof Error ? error.message : String(error),
      keptOldModel: true,
    };
  }
}
