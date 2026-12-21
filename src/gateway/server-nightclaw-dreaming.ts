import type { GatewayScheduler } from "../infra/gateway-scheduler.js";
import {
  runDreamingPass,
  type DreamingPassInput,
} from "../infra/nightclaw-dreaming.js";
import { scheduleGatewayIdleTask } from "./server-idle-task.js";

export type NightclawDreamingIdleTaskParams = {
  scheduler: GatewayScheduler;
  delayMs?: number;
  isBusy: () => boolean;
  isClosing: () => boolean;
  log: { warn: (message: string) => void };
};

export function startNightclawDreamingIdleTask(params: NightclawDreamingIdleTaskParams): void {
  const delayMs = params.delayMs ?? 5 * 60 * 1000;
  scheduleGatewayIdleTask({
    id: "nightclaw:dreaming",
    scheduler: params.scheduler,
    delayMs,
    retryDelayMs: Math.max(1_000, delayMs),
    isClosing: params.isClosing,
    isBusy: params.isBusy,
    log: params.log,
    errorMessage: "NightClaw idle dreaming failed",
    run: async (signal) => {
      const input: DreamingPassInput = {
        now: Date.now(),
        quietHours: { startHour: 1, endHour: 5 },
        ownerActive: () => false,
        urgentGoalActive: () => false,
        facts: [],
        completedCards: [],
      };
      signal.throwIfAborted();
      await runDreamingPass(input);
    },
  });
}
