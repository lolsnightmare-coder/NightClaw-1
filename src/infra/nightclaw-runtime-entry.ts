import { execSync } from "node:child_process";
import path from "node:path";
import { runNightclawExperiment } from "./nightclaw-experiment.js";

export type NightclawRuntimeEntryOptions = {
  repoDir?: string;
  baseRef?: string;
  apply?: string;
  test?: string;
  experimentId?: string;
};

export async function execGit(
  args: readonly string[],
  options: { cwd: string },
): Promise<{ stdout: string; stderr?: string; exitCode: number }> {
  try {
    const stdout = execSync(`git ${args.map((arg) => JSON.stringify(arg)).join(" ")}`, {
      cwd: options.cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { stdout, exitCode: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; status?: number };
    return {
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? String(error),
      exitCode: failure.status ?? 1,
    };
  }
}

export async function runNightclawRuntimeEntry(
  options: NightclawRuntimeEntryOptions = {},
): Promise<Awaited<ReturnType<typeof runNightclawExperiment>>> {
  return await runNightclawExperiment({
    repoDir: path.resolve(options.repoDir ?? process.cwd()),
    ...(options.baseRef ? { baseRef: options.baseRef } : {}),
    git: execGit,
    apply: async (worktreeDir) => {
      execSync(options.apply ?? "true", { cwd: worktreeDir, stdio: "inherit" });
      return undefined;
    },
    test: async (worktreeDir) => {
      try {
        execSync(options.test ?? "true", { cwd: worktreeDir, stdio: "pipe" });
        return [{ name: options.test ?? "true", ok: true }];
      } catch (error) {
        return [{ name: options.test ?? "true", ok: false, detail: String(error) }];
      }
    },
    ...(options.experimentId ? { experimentId: options.experimentId } : {}),
  });
}
