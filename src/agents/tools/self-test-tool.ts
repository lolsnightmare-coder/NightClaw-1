import fs from "node:fs";
import path from "node:path";
import { Type } from "typebox";
import { runExec } from "../../process/exec.js";
import type { AnyAgentTool } from "./common.js";
import { jsonResult } from "./common.js";

const Schema = Type.Object(
  {
    args: Type.Optional(Type.Array(Type.String(), { description: "Extra arguments passed to the project self-test command" })),
  },
  { additionalProperties: false },
);

export type SelfTestToolOptions = {
  cwd?: string;
  command?: string[];
};

export function createSelfTestTool(options?: SelfTestToolOptions): AnyAgentTool {
  const cwd = options?.cwd;
  return {
    label: "Self Test",
    name: "self_test",
    displaySummary: "Run the project self-test and read the result",
    description:
      "Run the project's self-test command and return its stdout, stderr, and exit status. Use when you want to verify a change. Run it after changing code, read the failure, fix and run again.",
    parameters: Schema,
    execute: async (_toolCallId, rawArgs) => {
      const params = (rawArgs ?? {}) as Record<string, unknown>;
      const extra = Array.isArray(params.args) ? params.args.filter((x): x is string => typeof x === "string") : [];
      let command = options?.command;
      if (!command) {
        if (cwd && fs.existsSync(path.join(cwd, "package.json"))) {
          command = ["pnpm", "test"];
        } else {
          return jsonResult({
            args: [],
            exitCode: null,
            stdout: "",
            stderr: "no self-test command configured for this project",
          });
        }
      }
      const args = [...command.slice(1), ...extra];
      try {
        const result = await runExec(command[0]!, args, { cwd, timeoutMs: 300_000 });
        return jsonResult({
          args: [command[0]!, ...args],
          exitCode: 0,
          stdout: result.stdout,
          stderr: result.stderr,
        });
      } catch (error: unknown) {
        const err = error as { code?: unknown; stdout?: unknown; stderr?: unknown; message?: unknown };
        return jsonResult({
          args: [command[0]!, ...args],
          exitCode: typeof err.code === "number" ? err.code : 1,
          stdout: typeof err.stdout === "string" ? err.stdout : "",
          stderr: typeof err.stderr === "string" ? err.stderr : String(err.message ?? err),
        });
      }
    },
  };
}
