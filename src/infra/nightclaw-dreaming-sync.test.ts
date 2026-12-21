import path from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  createPluginStateKeyedStoreForTests,
  openOpenClawStateDatabase,
  resetPluginStateStoreForTests,
} from "openclaw/plugin-sdk/plugin-state-test-runtime";
import { closeOpenClawStateDatabaseAsync } from "openclaw/plugin-sdk/sqlite-runtime-testing";
import { useAutoCleanupTempDirTracker } from "openclaw/plugin-sdk/test-env";
import { configureMemoryCoreState, readMemoryCoreWorkspaceEntries, writeMemoryCoreWorkspaceEntry } from "../../extensions/memory-core/src/dreaming-state.js";
import { SHORT_TERM_RECALL_NAMESPACE } from "../../extensions/memory-core/src/dreaming-state.js";
import { syncNightclawDreamingInputs } from "./nightclaw-dreaming-sync.js";

const tempDirs = useAutoCleanupTempDirTracker((cleanup) =>
  afterEach(async () => {
    configureMemoryCoreState(() => {
      throw new Error("closed");
    });
    await closeOpenClawStateDatabaseAsync();
    resetPluginStateStoreForTests();
    cleanup();
  }),
);

test("sync reads a memory-core fact and a completed Workboard card without env files", async () => {
  const root = tempDirs.make("sync-");
  const env = { OPENCLAW_STATE_DIR: root };
  configureMemoryCoreState(<T>(options: any) => createPluginStateKeyedStoreForTests<T>("memory-core", { ...options, env }));
  const workspaceDir = path.join(root, "workspace");
  const db = openOpenClawStateDatabase({ env });

  await writeMemoryCoreWorkspaceEntry({
    namespace: SHORT_TERM_RECALL_NAMESPACE,
    workspaceDir,
    key: "fact-1",
    value: {
      key: "fact-1",
      path: "memory.md",
      startLine: 1,
      endLine: 1,
      source: "memory",
      snippet: "owner prefers tea",
      recallCount: 1,
      dailyCount: 1,
      groundedCount: 0,
      totalScore: 1,
      maxScore: 1,
      firstRecalledAt: new Date().toISOString(),
      lastRecalledAt: new Date().toISOString(),
      queryHashes: [],
      recallDays: [],
      conceptTags: [],
    },
  });

  const stateDir = path.join(root, "state");
  const completedCard = { id: "card-1", title: "Done", status: "completed", updatedAt: Date.now(), completedAt: Date.now() };

  await syncNightclawDreamingInputs({
    stateDir,
    env: {},
    providers: {
      readFacts: async () => {
        const entries = await readMemoryCoreWorkspaceEntries<any>({ namespace: SHORT_TERM_RECALL_NAMESPACE, workspaceDir });
        return entries.map((entry) => ({ id: entry.key, text: entry.value.snippet, updatedAt: Date.now() }));
      },
      readCompletedCards: async () => [completedCard as any],
    },
  });

  const fsMod = await import("node:fs/promises");
  const facts = JSON.parse(await fsMod.readFile(`${stateDir}/nightclaw-dreaming-facts.json`, "utf8"));
  const cards = JSON.parse(await fsMod.readFile(`${stateDir}/nightclaw-dreaming-cards.json`, "utf8"));
  expect(facts).toHaveLength(1);
  expect(facts[0].text).toBe("owner prefers tea");
  expect(cards).toHaveLength(1);
  expect(cards[0].id).toBe("card-1");
  await closeOpenClawStateDatabaseAsync();
});
