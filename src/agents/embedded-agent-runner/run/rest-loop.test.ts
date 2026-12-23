import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeAttemptResult } from "../run.overflow-compaction.fixture.js";

const physicalCompaction = vi.hoisted(() => vi.fn());
vi.mock("../compact.runtime.js", () => ({
  compactEmbeddedAgentSessionOnDemand: physicalCompaction,
}));
import {
  createOverflowRunParams,
  mockedRunEmbeddedAttempt,
  resetSharedRunIntegrationHarnessMocks,
  type TestRunEmbeddedAgent,
} from "../run.overflow-compaction.harness.js";
import {
  cleanupSharedRunIntegrationSessions,
  createSharedRunIntegrationSession,
  loadSharedRunIntegrationHarness,
} from "../run.shared-integration-harness.test-support.js";

describe("embedded loop rest cycle", () => {
  let runEmbeddedAgent: TestRunEmbeddedAgent;
  let session: Awaited<ReturnType<typeof createSharedRunIntegrationSession>>;

  beforeAll(async () => {
    try {
      runEmbeddedAgent = await loadSharedRunIntegrationHarness();
    } catch (e) {
      console.error("WARMUP ERROR:", e);
      throw e;
    }
  });

  beforeEach(async () => {
    resetSharedRunIntegrationHarnessMocks();
    mockedRunEmbeddedAttempt.mockResolvedValue(
      makeAttemptResult({ assistantTexts: ["done"] }),
    );
    session = await createSharedRunIntegrationSession();
  });

  afterEach(async () => {
    await session.cleanup();
  });

  afterAll(async () => {
    await cleanupSharedRunIntegrationSessions();
  });

  it("rests once then resumes and finishes", async () => {
    const stateFile = path.join(os.tmpdir(), `rest-plan-${Date.now()}.json`);
    const restSleep = vi.fn(async () => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const params = {
      ...session.runParams,
      restWorkMinutes: 0,
      restRestMinutes: 1,
      restLastWorkStartMs: Date.now() - 120_000,
      restRestMinutes: 0,
      restSleep,
      restStateFile: stateFile,
    };
    const result = await runEmbeddedAgent(params);
    expect(result).toBeTruthy();
    // rest plan saved
    const raw = await fs.readFile(stateFile, "utf8");
    const plan = JSON.parse(raw);
    expect(typeof plan.nextWakeTime).toBe("number");
    // rest logged
    const logs = logSpy.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.includes("rest start"))).toBe(true);
    expect(logs.some((l) => l.includes("rest end"))).toBe(true);
    // sleep called (rest duration)
    expect(restSleep).toHaveBeenCalled();
    // provider attempt happened after rest
    expect(mockedRunEmbeddedAttempt).toHaveBeenCalled();
    logSpy.mockRestore();
    await fs.rm(stateFile, { force: true });
  });

  it("waits for a saved wake time then continues", async () => {
    const stateFile = path.join(os.tmpdir(), `rest-saved-${Date.now()}.json`);
    const futureWake = Date.now() + 5000;
    await fs.writeFile(stateFile, JSON.stringify({ nextWakeTime: futureWake }), "utf8");
    const restSleep = vi.fn(async () => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const params = {
      ...session.runParams,
      restWorkMinutes: 1000,
      restRestMinutes: 1000,
      restLastWorkStartMs: Date.now(),
      restSleep,
      restStateFile: stateFile,
    };
    const result = await runEmbeddedAgent(params);
    expect(result).toBeTruthy();
    expect(restSleep).toHaveBeenCalled();
    const waited = restSleep.mock.calls[0]?.[0] ?? 0;
    expect(waited).toBeGreaterThanOrEqual(0);
    expect(mockedRunEmbeddedAttempt).toHaveBeenCalled();
    logSpy.mockRestore();
    await fs.rm(stateFile, { force: true });
  });
});