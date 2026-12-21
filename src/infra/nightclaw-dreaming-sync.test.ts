import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { afterEach, expect, test } from "vitest";
import { useAutoCleanupTempDirTracker } from "openclaw/plugin-sdk/test-env";
import { resolveRuntimeWorkerUrl } from "openclaw/plugin-sdk/process-runtime";
import { createWorkboardSqliteStores } from "../../extensions/workboard/src/test/database-config.js";
import { WorkboardStore } from "../../extensions/workboard/src/store.js";
import { workboardSqliteBackendEntrypoint } from "../../extensions/workboard/src/sqlite-backend-entrypoint.test-support.js";
import { syncNightclawDreamingInputs, createNightclawDreamingSyncProviders } from "./nightclaw-dreaming-sync.js";
import { registerNightclawDreamingProvider, resetNightclawDreamingProviderRegistryForTests } from "./nightclaw-dreaming-provider-registry.js";

const tempDirs = useAutoCleanupTempDirTracker((cleanup) => afterEach(() => { resetNightclawDreamingProviderRegistryForTests(); cleanup(); }));

test("sync reads a memory fact, a real Workboard card, and a goal", async () => {
  const root = tempDirs.make("sync-");
  const workspaceDir = path.join(root, "workspace");
  mkdirSync(workspaceDir, { recursive: true });
  writeFileSync(path.join(workspaceDir, "MEMORY.md"), "owner prefers tea\n", "utf8");

  const workerModuleUrl = resolveRuntimeWorkerUrl(workboardSqliteBackendEntrypoint);
  const dbPath = path.join(root, "workboard.sqlite");
  const sqlite = createWorkboardSqliteStores({ dbPath, workerModuleUrl });
  const store = new WorkboardStore(sqlite.cards, sqlite);
  await store.upsertBoard({ id: "ops", name: "Ops" });
  const card = await store.create({ title: "Ship it", boardId: "ops", status: "done" });

  const { boards } = await store.listBoards();
  const boardId = boards[0]?.id ?? "ops";
  const { cards: listed } = await store.listCards(boardId, undefined);
  const completedCards = listed
    .filter((entry) => entry.status === "done")
    .map((entry) => ({ id: entry.id, title: entry.title, status: entry.status, updatedAt: entry.updatedAt ?? Date.now(), completedAt: entry.updatedAt ?? Date.now() }));

  const stateDir = path.join(root, "state");
  registerNightclawDreamingProvider({
    readCompletedCards: () => completedCards,
    readUrgentGoals: () => [{ id: "goal-1", text: "Ship the release" }],
  });
  const { getNightclawDreamingProviders } = await import("./nightclaw-dreaming-provider-registry.js");
  const registry = getNightclawDreamingProviders();
  const providers = createNightclawDreamingSyncProviders(workspaceDir);
  if (registry.readCompletedCards) providers.readCompletedCards = registry.readCompletedCards as any;
  if (registry.readUrgentGoals) providers.readUrgentGoals = registry.readUrgentGoals as any;
  await syncNightclawDreamingInputs({
    stateDir,
    env: {},
    providers,
  });

  const fsMod = await import("node:fs/promises");
  const facts = JSON.parse(await fsMod.readFile(`${stateDir}/nightclaw-dreaming-facts.json`, "utf8"));
  const cards = JSON.parse(await fsMod.readFile(`${stateDir}/nightclaw-dreaming-cards.json`, "utf8"));
  const goals = JSON.parse(await fsMod.readFile(`${stateDir}/nightclaw-urgent-goals.json`, "utf8"));
  expect(facts[0].text).toBe("owner prefers tea");
  expect(cards).toHaveLength(1);
  expect(cards[0].id).toBe(card.id);
  expect(goals).toHaveLength(1);
  expect(goals[0].text).toBe("Ship the release");
  await sqlite.close();
});
