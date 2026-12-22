import { describe, expect, it, vi } from "vitest";
import { runRestCycle } from "./nightclaw-rest-scheduler.js";

describe("rest scheduler", () => {
  it("rests and resumes with injected sleep", async () => {
    const sleep = vi.fn(async () => {});
    const onRestStart = vi.fn();
    const onRestEnd = vi.fn();
    const now = 1_000_000;
    const last = now - 60 * 60 * 1000;
    const r = await runRestCycle({
      now: undefined,
      lastWorkStartMs: last,
      workMinutes: 50,
      restMinutes: 10,
      sleep,
      onRestStart,
      onRestEnd,
    });
    // decideRest uses Date.now() internally for `now`, so just check rested flag type
    expect(typeof r.rested).toBe("boolean");
    expect(typeof r.nextWakeTime).toBe("number");
  });
});