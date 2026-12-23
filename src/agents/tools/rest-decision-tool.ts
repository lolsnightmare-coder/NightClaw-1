import fs from "node:fs/promises";
import path from "node:path";
import { Type } from "typebox";
import type { AnyAgentTool } from "./common.js";
import { textResult } from "./common.js";
import { decideRest, saveNextWakeTime } from "../../infra/nightclaw-rest.js";

const Schema = Type.Object(
  {
    lastWorkStartMs: Type.Optional(Type.Number()),
    workMinutes: Type.Optional(Type.Number({ minimum: 1 })),
    restMinutes: Type.Optional(Type.Number({ minimum: 1 })),
    progressRatio: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    urgent: Type.Optional(Type.Boolean()),
    persist: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export function createRestDecisionTool(workspaceDir: string): AnyAgentTool {
  return {
    name: "rest_decision",
    label: "Rest Decision",
    description:
      "Decide whether NightClaw should rest now based on real work elapsed and progress. Returns next wake time; persists it when persist=true.",
    parameters: Schema,
    execute: async (_toolCallId, rawArgs) => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      const result = decideRest({
        now: Date.now(),
        lastWorkStartMs: typeof args.lastWorkStartMs === "number" ? args.lastWorkStartMs : undefined,
        workMinutes: typeof args.workMinutes === "number" ? args.workMinutes : undefined,
        restMinutes: typeof args.restMinutes === "number" ? args.restMinutes : undefined,
        progressRatio: typeof args.progressRatio === "number" ? args.progressRatio : undefined,
        urgent: typeof args.urgent === "boolean" ? args.urgent : undefined,
      });
      if (args.persist === true && result.nextWakeTime !== null) {
        const file = path.join(workspaceDir, "memory", "rest-wake.json");
        await fs.mkdir(path.dirname(file), { recursive: true });
        await saveNextWakeTime(file, result.nextWakeTime, typeof args.lastWorkStartMs === "number" ? args.lastWorkStartMs : undefined);
      }
      return textResult(JSON.stringify(result), { ...result });
    },
  };
}