import { describe, expect, it } from "vitest";
import {
  buildNightclawAgentTurnMessage,
  detectNightclawStopMarker,
  extractNightclawMission,
  localDayKey,
  nextLocalMidnight,
  runNightclawAgentLoop,
  type NightclawAgentLoopEvent,
  type NightclawAgentLoopState,
  type NightclawAgentTurnRequest,
} from "./nightclaw-agent-loop.js";

function memoryFiles() {
  const files = new Map<string, string>();
  return {
    files,
    fileExists: async (filePath: string) => files.has(filePath),
    readTextFile: async (filePath: string) => {
      const value = files.get(filePath);
      if (value === undefined) {
        throw new Error(`missing ${filePath}`);
      }
      return value;
    },
    writeTextFile: async (filePath: string, content: string) => {
      files.set(filePath, content);
    },
    appendTextFile: async (filePath: string, content: string) => {
      files.set(filePath, `${files.get(filePath) ?? ""}${content}`);
    },
  };
}

describe("nightclaw agent loop helpers", () => {
  it("extracts the YOUR MISSION section from AGENTS.md", () => {
    const text = [
      "# Agent notes",
      "Intro text.",
      "",
      "## YOUR MISSION",
      "Code 10 to 13 hours a day until 184 hours total.",
      "Stop at your daily quota.",
      "",
      "## Other section",
      "Ignore this.",
    ].join("\n");
    const mission = extractNightclawMission(text);
    expect(mission).toContain("YOUR MISSION");
    expect(mission).toContain("Code 10 to 13 hours a day");
    expect(mission).not.toContain("Ignore this.");
  });

  it("falls back to the full text when no YOUR MISSION section exists", () => {
    expect(extractNightclawMission("  Build the game.  ")).toBe("Build the game.");
  });

  it("detects stop markers and day boundaries", () => {
    expect(detectNightclawStopMarker("All done. QUOTA DONE")).toBe("QUOTA DONE");
    expect(detectNightclawStopMarker("TASK COMPLETE")).toBe("TASK COMPLETE");
    expect(detectNightclawStopMarker("still working")).toBeNull();
    const noon = new Date(2026, 11, 25, 12, 0, 0).getTime();
    expect(localDayKey(noon)).toBe("2026-12-25");
    expect(localDayKey(nextLocalMidnight(noon))).toBe("2026-12-26");
  });

  it("builds a turn message that carries progress", () => {
    const state: NightclawAgentLoopState = {
      version: 1,
      dayKey: "2026-12-25",
      sessionId: "nightclaw-loop-2026-12-25",
      turnsTotal: 2,
      turnsToday: 2,
      consecutiveErrors: 0,
      lastTurnAt: 1,
      lastOutput: "Fixed the timer.",
      lastError: null,
      stopReason: null,
      wakeAt: null,
      history: [],
    };
    const message = buildNightclawAgentTurnMessage("YOUR MISSION: ship", state, 3);
    expect(message).toContain("YOUR MISSION: ship");
    expect(message).toContain("Fixed the timer.");
    expect(message).toContain("Completed turns today: 2");
  });
});

describe("runNightclawAgentLoop", () => {
  it("keeps one session across turns, resets at midnight, and stops on QUOTA DONE", async () => {
    const store = memoryFiles();
    const requests: NightclawAgentTurnRequest[] = [];
    const events: NightclawAgentLoopEvent[] = [];
    const outputs = ["Working on step 1", "Working on step 2", "QUOTA DONE for today"];
    let nowMs = new Date(2026, 11, 25, 9, 0, 0).getTime();
    const sleeps: number[] = [];

    const result = await runNightclawAgentLoop({
      mission: "YOUR MISSION: build the game",
      stateFile: "/state/state.json",
      logFile: "/state/log.txt",
      memoryFile: "/state/memory.md",
      turnTimeoutMs: 5_000,
      idleMs: 10,
      now: () => nowMs,
      sleep: async (ms) => {
        sleeps.push(ms);
        nowMs += ms;
      },
      ...store,
      onEvent: (event) => events.push(event),
      runTurn: async (request) => {
        requests.push(request);
        // Jump across midnight after the second turn, before the third starts.
        if (requests.length === 2) {
          nowMs = new Date(2026, 11, 26, 0, 1, 0).getTime();
        }
        return { output: outputs[requests.length - 1] ?? "", exitCode: 0 };
      },
    });

    expect(result.stopped).toBe(true);
    expect(result.reason).toBe("QUOTA DONE");
    // Same session for the first two turns of the same day.
    expect(requests[0]?.sessionId).toBe("nightclaw-loop-2026-12-25");
    expect(requests[1]?.sessionId).toBe("nightclaw-loop-2026-12-25");
    // New session after midnight.
    expect(requests[2]?.sessionId).toBe("nightclaw-loop-2026-12-26");
    expect(events.some((event) => event.type === "day-reset")).toBe(true);
    expect(result.state.turnsToday).toBe(1);
    expect(result.state.turnsTotal).toBe(3);
    // Scheduled wake for next local midnight.
    expect(result.state.wakeAt).toBe(nextLocalMidnight(nowMs));
    expect(store.files.get("/state/memory.md")).toContain("Reason: QUOTA DONE");
    expect(store.files.get("/state/log.txt")).toContain("marker=QUOTA DONE");
    const saved = JSON.parse(store.files.get("/state/state.json") ?? "{}") as NightclawAgentLoopState;
    expect(saved.sessionId).toBe("nightclaw-loop-2026-12-26");
  });

  it("recovers from a timed-out turn without restarting the gateway", async () => {
    const store = memoryFiles();
    const requests: NightclawAgentTurnRequest[] = [];
    const events: NightclawAgentLoopEvent[] = [];
    let nowMs = new Date(2026, 11, 25, 9, 0, 0).getTime();

    const result = await runNightclawAgentLoop({
      mission: "YOUR MISSION: build the game",
      stateFile: "/state/state.json",
      logFile: "/state/log.txt",
      idleMs: 10,
      now: () => nowMs,
      sleep: async (ms) => {
        nowMs += ms;
      },
      ...store,
      onEvent: (event) => events.push(event),
      runTurn: async (request) => {
        requests.push(request);
        if (requests.length === 1) {
          return { output: "partial", exitCode: null, timedOut: true, error: "turn timed out" };
        }
        return { output: "Recovered and finished. TASK COMPLETE", exitCode: 0 };
      },
    });

    expect(requests).toHaveLength(2);
    expect(requests[0]?.sessionId).toBe(requests[1]?.sessionId);
    expect(events.some((event) => event.type === "turn-error" && event.timedOut)).toBe(true);
    expect(result.reason).toBe("TASK COMPLETE");
    expect(result.state.lastError).toBeNull();
    expect(store.files.get("/state/log.txt")).toContain("error=");
    expect(store.files.get("/state/state.json")).toContain("\"consecutiveErrors\": 0");
  });

  it("stops immediately when a stop file exists", async () => {
    const store = memoryFiles();
    store.files.set("/state/STOP", "stop");
    let called = false;
    const result = await runNightclawAgentLoop({
      mission: "YOUR MISSION: build the game",
      stateFile: "/state/state.json",
      logFile: "/state/log.txt",
      stopFile: "/state/STOP",
      ...store,
      runTurn: async () => {
        called = true;
        return { output: "", exitCode: 0 };
      },
    });
    expect(called).toBe(false);
    expect(result.reason).toBe("stop-file");
  });

  it("stops on TASK COMPLETE with no scheduled wake", async () => {
    const store = memoryFiles();
    const result = await runNightclawAgentLoop({
      mission: "YOUR MISSION: build the game",
      stateFile: "/state/state.json",
      logFile: "/state/log.txt",
      memoryFile: "/state/memory.md",
      ...store,
      runTurn: async () => ({ output: "TASK COMPLETE", exitCode: 0 }),
    });
    expect(result.reason).toBe("TASK COMPLETE");
    expect(result.state.wakeAt).toBeNull();
  });
});
