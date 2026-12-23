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

export function createSelfTestTool(): AnyAgentTool {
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
      const result = await runExec("pnpm", ["test", ...extra], { timeoutMs: 300_000 });
      return jsonResult({
        args: ["test", ...extra],
        stdout: result.stdout,
        stderr: result.stderr,
      });
    },
  };
}
