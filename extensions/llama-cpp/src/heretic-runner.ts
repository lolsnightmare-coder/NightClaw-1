import fs from "node:fs";
import path from "node:path";
import { getNightclawResourceGuard } from "openclaw/plugin-sdk/nightclaw-runtime";
import type { LlamaCppHardware } from "./hardware.js";
import { preflightLocalHeretic } from "./heretic.js";

export type LocalHereticRunResult =
  | { ok: true; outputPath: string; bytes: number; command: string; args: string[] }
  | { ok: false; code: string; reason: string; keptOldModel: true };

export async function runLocalHeretic(params: {
  hardware: LlamaCppHardware;
  ownerOptIn: boolean;
  pythonAvailable: boolean;
  baseModelUrl: string;
  outputPath: string;
  tempDir: string;
  execFileNoShell: (
    command: string,
    args: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number },
  ) => Promise<{ stdout: string; stderr: string }>;
  verifyOutput?: (outputPath: string) => Promise<{ ok: boolean; reason?: string }>;
}): Promise<LocalHereticRunResult> {
  const preflight = preflightLocalHeretic(params);
  if (!preflight.allowed) {
    return { ok: false, code: preflight.code, reason: preflight.reason, keptOldModel: true };
  }
  const outputDir = path.dirname(params.outputPath);
  await fs.promises.mkdir(outputDir, { recursive: true, mode: 0o700 });
  await fs.promises.mkdir(params.tempDir, { recursive: true, mode: 0o700 });
  try {
    await getNightclawResourceGuard().runHeavyJob({ kind: "heretic", priority: "owner" }, async () => {
      await params.execFileNoShell(preflight.command, preflight.args, {
        cwd: params.tempDir,
        env: { PATH: process.env.PATH ?? "" },
      });
    });
    const stat = await fs.promises.stat(params.outputPath);
    if (!stat.isFile() || stat.size === 0) {
      throw new Error("Heretic did not write a usable model file");
    }
    const verify = params.verifyOutput
      ? await params.verifyOutput(params.outputPath)
      : { ok: true };
    if (!verify.ok) {
      throw new Error(verify.reason ?? "Heretic output failed verification");
    }
    return {
      ok: true,
      outputPath: params.outputPath,
      bytes: stat.size,
      command: preflight.command,
      args: preflight.args,
    };
  } catch (error) {
    await fs.promises.rm(params.outputPath, { force: true }).catch(() => undefined);
    await fs.promises.rm(params.tempDir, { recursive: true, force: true }).catch(() => undefined);
    return {
      ok: false,
      code: "heretic-failed",
      reason: error instanceof Error ? error.message : String(error),
      keptOldModel: true,
    };
  }
}
