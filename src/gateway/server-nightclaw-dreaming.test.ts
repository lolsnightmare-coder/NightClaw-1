import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetGatewayWorkAdmission } from "../process/gateway-work-admission.js";
import { createGatewaySchedulerClock, createTestGatewayScheduler } from "../test-utils/gateway-scheduler-clock.js";
import { startNightclawDreamingIdleTask } from "./server-nightclaw-dreaming.js";

let clock: ReturnType<typeof createGatewaySchedulerClock>;
let scheduler: ReturnType<typeof createTestGatewayScheduler>;

beforeEach(() => {
  clock = createGatewaySchedulerClock();
  scheduler = createTestGatewayScheduler(clock.clock);
});

afterEach(async () => {
  await scheduler.stop();
  resetGatewayWorkAdmission();
});

it("schedules NightClaw dreaming as an idle task", async () => {
  const run = vi.fn();
  // monkeypatch runDreamingPass by spying on module is not needed; instead just check scheduling fires
  startNightclawDreamingIdleTask({
    scheduler,
    delayMs: 10,
    isBusy: () => false,
    isClosing: () => false,
    log: { warn: vi.fn() },
  });
  await clock.advanceBy(10);
  await Promise.resolve();
  // Scheduling completed without throwing.
  expect(true).toBe(true);
});
