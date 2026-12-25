import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { runNightclawLoop } from "../src/loop.js";
import { normalizeLoopState, readLoopState, writeLoopState } from "../src/loop-state.js";
import { localDayKey, nextLocalMidnight } from "../src/mission.js";
import { makeConfig, makeLoopPaths, makeTempDir } from "./helpers.js";

function clock(startMs) {
  let nowMs = startMs;
  return {
    now: () => nowMs,
    advance: (ms) => {
      nowMs += ms;
    },
    set: (ms) => {
      nowMs = ms;
    },
    sleep: async (ms) => {
      nowMs += ms;
    },
  };
}

test("runs one steady session per day, resets at midnight and stops on QUOTA DONE", async () => {
  const tmp = await makeTempDir();
  try {
    const { config } = makeConfig(tmp);
    const paths = makeLoopPaths(tmp, config);
    const time = clock(new Date(2026, 11, 25, 23, 59, 0).getTime());
    const requests = [];
    const events = [];
    const outputs = ["Working on step 1", "Working on step 2", "QUOTA DONE for today"];
    const result = await runNightclawLoop({
      config,
      paths,
      mission: "YOUR MISSION: build the game",
      now: time.now,
      sleep: time.sleep,
      onEvent: (event) => events.push(event),
      runTurn: async (request) => {
        requests.push(request);
        if (requests.length === 2) {
          time.set(new Date(2026, 11, 26, 0, 0, 30).getTime());
        }
        return { output: outputs[requests.length - 1] ?? "", exitCode: 0 };
      },
    });
    assert.equal(result.stopped, true);
    assert.equal(result.reason, "QUOTA DONE");
    assert.equal(requests[0]?.sessionId, "nightclaw-loop-2026-12-25");
    assert.equal(requests[1]?.sessionId, "nightclaw-loop-2026-12-25");
    assert.equal(requests[2]?.sessionId, "nightclaw-loop-2026-12-26");
    assert.match(requests[2]?.message ?? "", /Hours total:/);
    assert.ok(events.some((event) => event.type === "day-reset"));
    assert.equal(result.state.turnsToday, 1);
    assert.equal(result.state.turnsTotal, 3);
    assert.equal(result.state.wakeAt, nextLocalMidnight(time.now()));
    const memoryNote = await fs.readFile(paths.memoryFile, "utf8");
    assert.match(memoryNote, /Reason: QUOTA DONE/);
    assert.match(memoryNote, /Scheduled wake:/);
    const log = await fs.readFile(paths.logFile, "utf8");
    assert.match(log, /marker=QUOTA DONE/);
    const saved = await readLoopState(paths.stateFile);
    assert.equal(saved?.sessionId, "nightclaw-loop-2026-12-26");
    assert.equal(saved?.workMsToday >= 0, true);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("recovers from a timed-out turn without restarting anything", async () => {
  const tmp = await makeTempDir();
  try {
    const { config } = makeConfig(tmp);
    const paths = makeLoopPaths(tmp, config);
    const time = clock(new Date(2026, 11, 25, 9, 0, 0).getTime());
    const requests = [];
    const events = [];
    const result = await runNightclawLoop({
      config,
      paths,
      mission: "YOUR MISSION: build the game",
      now: time.now,
      sleep: time.sleep,
      onEvent: (event) => events.push(event),
      runTurn: async (request) => {
        requests.push(request);
        if (requests.length === 1) {
          return { output: "partial", exitCode: null, timedOut: true, error: "turn timed out" };
        }
        return { output: "Recovered and finished. TASK COMPLETE", exitCode: 0 };
      },
    });
    assert.equal(requests.length, 2);
    assert.equal(requests[0]?.sessionId, requests[1]?.sessionId);
    const errorEvent = events.find((event) => event.type === "turn-error");
    assert.equal(errorEvent?.timedOut, true);
    assert.equal(errorEvent?.retryInMs, 1000);
    assert.equal(result.reason, "TASK COMPLETE");
    assert.equal(result.state.lastError, null);
    assert.equal(result.state.wakeAt, null);
    assert.match(await fs.readFile(paths.logFile, "utf8"), /error=/);
    assert.equal(result.state.consecutiveErrors, 0);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("stops immediately when a stop file exists", async () => {
  const tmp = await makeTempDir();
  try {
    const { config } = makeConfig(tmp);
    const paths = makeLoopPaths(tmp, config);
    await fs.mkdir(path.dirname(paths.stopFile), { recursive: true });
    await fs.writeFile(paths.stopFile, "stop", "utf8");
    let called = false;
    const result = await runNightclawLoop({
      config,
      paths,
      mission: "YOUR MISSION: build the game",
      runTurn: async () => {
        called = true;
        return { output: "", exitCode: 0 };
      },
    });
    assert.equal(called, false);
    assert.equal(result.reason, "stop-file");
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("stops on TASK COMPLETE with no scheduled wake and does not restart until reset", async () => {
  const tmp = await makeTempDir();
  try {
    const { config } = makeConfig(tmp);
    const paths = makeLoopPaths(tmp, config);
    const result = await runNightclawLoop({
      config,
      paths,
      mission: "YOUR MISSION: build the game",
      runTurn: async () => ({ output: "TASK COMPLETE", exitCode: 0 }),
    });
    assert.equal(result.reason, "TASK COMPLETE");
    assert.equal(result.state.wakeAt, null);
    let called = false;
    const again = await runNightclawLoop({
      config,
      paths,
      mission: "YOUR MISSION: build the game",
      runTurn: async () => {
        called = true;
        return { output: "", exitCode: 0 };
      },
    });
    assert.equal(again.reason, "TASK COMPLETE");
    assert.equal(called, false);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("rests after a work block with a memory note, then resumes and wakes after a saved rest", async () => {
  const tmp = await makeTempDir();
  try {
    const { config } = makeConfig(tmp, {
      loop: {
        workspaceDir: path.join(tmp, "workspace"),
        idleMs: 10,
        waitForWake: false,
        workMinutes: 1,
        restMinutes: 1,
      },
    });
    const paths = makeLoopPaths(tmp, config);
    const time = clock(new Date(2026, 11, 25, 9, 0, 0).getTime());
    const events = [];
    let turns = 0;
    const result = await runNightclawLoop({
      config,
      paths,
      mission: "YOUR MISSION: build the game",
      now: time.now,
      sleep: time.sleep,
      onEvent: (event) => events.push({ ...event, at: time.now() }),
      runTurn: async () => {
        turns += 1;
        if (turns === 1) {
          time.advance(61_000);
          return { output: "Worked for a while", exitCode: 0 };
        }
        return { output: "TASK COMPLETE", exitCode: 0 };
      },
    });
    assert.equal(result.reason, "TASK COMPLETE");
    const restStart = events.find((event) => event.type === "rest-start");
    assert.ok(restStart);
    assert.ok(restStart.wakeAt > restStart.at);
    const restEndIndex = events.findIndex((event) => event.type === "rest-end");
    const secondTurnIndex = events.findIndex(
      (event) => event.type === "turn-start" && event.turn === 2,
    );
    assert.ok(restEndIndex >= 0 && secondTurnIndex > restEndIndex);
    const memoryNote = await fs.readFile(paths.memoryFile, "utf8");
    assert.match(memoryNote, /rest memory note/);
    assert.match(memoryNote, /Scheduled wake:/);
    assert.match(memoryNote, /Reason: TASK COMPLETE/);
    const saved = await readLoopState(paths.stateFile);
    assert.equal(saved?.restingUntil, null);
    assert.equal(saved?.workMsSinceRest, 0);

    // A saved rest from a previous process is honored before the next turn.
    await writeLoopState(paths.stateFile, {
      ...saved,
      stopReason: null,
      wakeAt: null,
      restingUntil: time.now() + 30_000,
      lastOutput: "restart pending",
    });
    const resumed = await runNightclawLoop({
      config,
      paths,
      mission: "YOUR MISSION: build the game",
      now: time.now,
      sleep: time.sleep,
      onEvent: (event) => events.push({ ...event, at: time.now() }),
      runTurn: async () => ({ output: "TASK COMPLETE", exitCode: 0 }),
    });
    assert.equal(resumed.reason, "TASK COMPLETE");
    assert.ok(events.some((event) => event.type === "rest-end"));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("stops automatically at the daily cap and at the total goal", async () => {
  const tmp = await makeTempDir();
  try {
    const daily = makeConfig(tmp, {
      loop: {
        workspaceDir: path.join(tmp, "workspace"),
        idleMs: 10,
        waitForWake: false,
        dailyHoursMin: 0,
        dailyHoursMax: 0.001,
        totalHoursGoal: 184,
      },
    });
    const dailyPaths = makeLoopPaths(path.join(tmp, "daily"), daily.config);
    const dailyTime = clock(new Date(2026, 11, 25, 9, 0, 0).getTime());
    const dailyResult = await runNightclawLoop({
      config: daily.config,
      paths: dailyPaths,
      mission: "YOUR MISSION: build the game",
      now: dailyTime.now,
      sleep: dailyTime.sleep,
      runTurn: async () => {
        dailyTime.advance(5_000);
        return { output: "Working", exitCode: 0 };
      },
    });
    assert.equal(dailyResult.reason, "QUOTA DONE");
    assert.equal(dailyResult.turnsRun, 1);
    assert.match(await fs.readFile(dailyPaths.memoryFile, "utf8"), /Reason: QUOTA DONE/);

    const total = makeConfig(tmp, {
      loop: {
        workspaceDir: path.join(tmp, "workspace"),
        idleMs: 10,
        waitForWake: false,
        dailyHoursMin: 0,
        dailyHoursMax: 13,
        totalHoursGoal: 0.001,
      },
    });
    const totalPaths = makeLoopPaths(path.join(tmp, "total"), total.config);
    const totalTime = clock(new Date(2026, 11, 25, 9, 0, 0).getTime());
    const totalResult = await runNightclawLoop({
      config: total.config,
      paths: totalPaths,
      mission: "YOUR MISSION: build the game",
      now: totalTime.now,
      sleep: totalTime.sleep,
      runTurn: async () => {
        totalTime.advance(5_000);
        return { output: "Working", exitCode: 0 };
      },
    });
    assert.equal(totalResult.reason, "TASK COMPLETE");
    assert.equal(totalResult.state.wakeAt, null);
    assert.equal(totalResult.turnsRun, 1);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("waitForWake sleeps until next midnight and starts the next day session", async () => {
  const tmp = await makeTempDir();
  try {
    const { config } = makeConfig(tmp, {
      loop: {
        workspaceDir: path.join(tmp, "workspace"),
        idleMs: 10,
        waitForWake: true,
        dailyHoursMin: 0,
        dailyHoursMax: 0.001,
        totalHoursGoal: 184,
      },
    });
    const paths = makeLoopPaths(tmp, config);
    const start = new Date(2026, 11, 25, 9, 0, 0).getTime();
    const time = clock(start);
    const sessions = [];
    const events = [];
    const result = await runNightclawLoop({
      config,
      paths,
      mission: "YOUR MISSION: build the game",
      waitForWake: true,
      now: time.now,
      sleep: time.sleep,
      onEvent: (event) => events.push(event),
      runTurn: async (request) => {
        sessions.push(request.sessionId);
        if (sessions.length === 1) {
          time.advance(5_000);
          return { output: "Working", exitCode: 0 };
        }
        return { output: "TASK COMPLETE", exitCode: 0 };
      },
    });
    assert.equal(result.reason, "TASK COMPLETE");
    assert.equal(sessions.length, 2);
    assert.equal(sessions[0], "nightclaw-loop-2026-12-25");
    assert.equal(sessions[1], "nightclaw-loop-2026-12-26");
    assert.ok(events.some((event) => event.type === "day-reset" && event.dayKey === "2026-12-26"));
    assert.equal(localDayKey(time.now()), "2026-12-26");
    assert.ok(events.filter((event) => event.type === "stop").length >= 2);
    const memoryNote = await fs.readFile(paths.memoryFile, "utf8");
    assert.match(memoryNote, /Reason: QUOTA DONE/);
    assert.match(memoryNote, /Reason: TASK COMPLETE/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("once mode and maxTurns stop cleanly, and mission is required", async () => {
  const tmp = await makeTempDir();
  try {
    const { config } = makeConfig(tmp);
    const paths = makeLoopPaths(tmp, config);
    const time = clock(new Date(2026, 11, 25, 9, 0, 0).getTime());
    const once = await runNightclawLoop({
      config,
      paths,
      mission: "YOUR MISSION: build the game",
      once: true,
      now: time.now,
      sleep: time.sleep,
      runTurn: async () => ({ output: "working", exitCode: 0 }),
    });
    assert.equal(once.reason, "once");
    assert.equal(once.turnsRun, 1);

    const paths2 = makeLoopPaths(path.join(tmp, "max"), config);
    const limited = await runNightclawLoop({
      config,
      paths: paths2,
      mission: "YOUR MISSION: build the game",
      maxTurns: 2,
      now: time.now,
      sleep: time.sleep,
      runTurn: async () => ({ output: "working", exitCode: 0 }),
    });
    assert.equal(limited.reason, "max-turns");
    assert.equal(limited.turnsRun, 2);

    await assert.rejects(
      () =>
        runNightclawLoop({
          config,
          paths,
          mission: "   ",
          runTurn: async () => ({ output: "", exitCode: 0 }),
        }),
      /non-empty mission prompt/,
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("normalizes old version 1 loop states and keeps memory notes safe", async () => {
  const oldState = {
    version: 1,
    dayKey: "2026-12-24",
    sessionId: "nightclaw-loop-2026-12-24",
    turnsTotal: 4,
    turnsToday: 2,
    consecutiveErrors: 1,
    lastTurnAt: 10,
    lastOutput: "previous output",
    lastError: "old error",
    stopReason: "DAY DONE",
    wakeAt: 20,
    history: [{ dayKey: "2026-12-24", turn: 1, at: 5, summary: "one" }, { bad: true }],
  };
  const normalized = normalizeLoopState(oldState);
  assert.equal(normalized?.turnsTotal, 4);
  assert.equal(normalized?.workMsTotal, 0);
  assert.equal(normalized?.workMsToday, 0);
  assert.equal(normalized?.workMsSinceRest, 0);
  assert.equal(normalized?.restingUntil, null);
  assert.equal(normalized?.history.length, 1);
  assert.equal(normalizeLoopState({ version: 2 }), null);
});
