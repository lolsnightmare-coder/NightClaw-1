import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  calculateNextWakeTime,
  decideRest,
  isResting,
  readNextWakeTime,
  saveNextWakeTime,
} from "./nightclaw-rest.js";

let tmp: string;
afterEach(async () => {
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
});

describe("nightclaw rest", () => {
  it("decides rest after 50 minutes by default", () => {
    const now = 1_000_000;
    const last = now - 51 * 60 * 1000;
    const d = decideRest({ now, lastWorkStartMs: last });
    expect(d.shouldRest).toBe(true);
    expect(d.nextWakeTime).toBe(calculateNextWakeTime(now, 10));
  });
  it("continues before limit", () => {
    const now = 1_000_000;
    const last = now - 10 * 60 * 1000;
    const d = decideRest({ now, lastWorkStartMs: last });
    expect(d.shouldRest).toBe(false);
  });
  it("configurable work/rest minutes", () => {
    const now = 1_000_000;
    const last = now - 6 * 60 * 1000;
    const d = decideRest({ now, lastWorkStartMs: last, workMinutes: 5, restMinutes: 3 });
    expect(d.shouldRest).toBe(true);
    expect(d.nextWakeTime - now).toBe(3 * 60 * 1000);
  });
  it("urgent prevents rest", () => {
    const now = 1_000_000;
    const last = now - 60 * 60 * 1000;
    const d = decideRest({ now, lastWorkStartMs: last, urgent: true });
    expect(d.shouldRest).toBe(false);
  });
  it("saves and reads next wake time", async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "rest-"));
    const f = path.join(tmp, "wake.json");
    const t = 12345;
    await saveNextWakeTime(f, t);
    expect(await readNextWakeTime(f)).toBe(t);
    expect(isResting(100, t)).toBe(true);
    expect(isResting(t + 1, t)).toBe(false);
  });
});