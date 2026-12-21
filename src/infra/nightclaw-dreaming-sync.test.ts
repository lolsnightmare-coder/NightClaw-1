import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { afterEach, expect, test } from "vitest";
import { useAutoCleanupTempDirTracker } from "openclaw/plugin-sdk/test-env";
import { syncNightclawDreamingInputs, createNightclawDreamingSyncProviders } from "./nightclaw-dreaming-sync.js";

const tempDirs = useAutoCleanupTempDirTracker((cleanup) => afterEach(() => cleanup()));

test("sync reads a memory fact and a completed Workboard card without env files", async () => {
  const root = tempDirs.make("sync-");
  const workspaceDir = path.join(root, "workspace");
  mkdirSync(workspaceDir, { recursive: true });
  writeFileSync(path.join(workspaceDir, "MEMORY.md"), "owner prefers tea\n", "utf8");
  writeFileSync(
    path.join(workspaceDir, "workboard-cards.json"),
    JSON.stringify([{ id: "card-1", title: "Done", status: "completed", updatedAt: 1, completedAt: 1 }]),
    "utf8",
  );

  const stateDir = path.join(root, "state");
  await syncNightclawDreamingInputs({
    stateDir,
    env: {},
    providers: createNightclawDreamingSyncProviders(workspaceDir),
  });

  const fsMod = await import("node:fs/promises");
  const facts = JSON.parse(await fsMod.readFile(`${stateDir}/nightclaw-dreaming-facts.json`, "utf8"));
  const cards = JSON.parse(await fsMod.readFile(`${stateDir}/nightclaw-dreaming-cards.json`, "utf8"));
  expect(facts.length).toBeGreaterThan(0);
  expect(facts[0].text).toBe("owner prefers tea");
  expect(cards).toHaveLength(1);
  expect(cards[0].id).toBe("card-1");
});
