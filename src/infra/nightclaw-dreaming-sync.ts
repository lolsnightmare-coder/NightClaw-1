import { mkdir } from "node:fs/promises";
import path from "node:path";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import type { DreamingCard, DreamingFact } from "./nightclaw-dreaming.js";

export type DreamingSyncProviders = {
  readFacts?: () => Promise<readonly DreamingFact[]> | readonly DreamingFact[];
  readCompletedCards?: () => Promise<readonly DreamingCard[]> | readonly DreamingCard[];
  readUrgentGoals?: () => Promise<readonly { id: string; text: string }[]> | readonly { id: string; text: string }[];
};

export type SyncNightclawDreamingInputsParams = {
  stateDir: string;
  providers?: DreamingSyncProviders;
  env?: NodeJS.ProcessEnv;
};

async function resolveValue<T>(value: T | (() => T | Promise<T>)): Promise<T> {
  if (typeof value === "function") {
    return await (value as () => T | Promise<T>)();
  }
  return value;
}

async function copyEnvFile(source: string | undefined, target: string): Promise<boolean> {
  if (!source) return false;
  const fsMod = await import("node:fs/promises");
  const data = await fsMod.readFile(source, "utf8");
  await fsMod.writeFile(target, data, "utf8");
  return true;
}

export async function syncNightclawDreamingInputs(params: SyncNightclawDreamingInputsParams): Promise<void> {
  const env = params.env ?? process.env;
  const stateDir = params.stateDir;
  await mkdir(stateDir, { recursive: true });
  const fsMod = await import("node:fs/promises");

  // Facts
  const factsTarget = `${stateDir}/nightclaw-dreaming-facts.json`;
  if (!(await copyEnvFile(env.NIGHTCLAW_MEMORY_FACTS_FILE, factsTarget))) {
    const facts = params.providers?.readFacts ? await resolveValue(params.providers.readFacts()) : [];
    await fsMod.writeFile(factsTarget, JSON.stringify(facts), "utf8");
  }

  // Cards
  const cardsTarget = `${stateDir}/nightclaw-dreaming-cards.json`;
  if (!(await copyEnvFile(env.NIGHTCLAW_WORKBOARD_CARDS_FILE, cardsTarget))) {
    const cards = params.providers?.readCompletedCards ? await resolveValue(params.providers.readCompletedCards()) : [];
    await fsMod.writeFile(cardsTarget, JSON.stringify(cards), "utf8");
  }

  // Goals
  const goalsTarget = `${stateDir}/nightclaw-urgent-goals.json`;
  if (!(await copyEnvFile(env.NIGHTCLAW_URGENT_GOALS_FILE, goalsTarget))) {
    const goals = params.providers?.readUrgentGoals ? await resolveValue(params.providers.readUrgentGoals()) : [];
    await fsMod.writeFile(goalsTarget, JSON.stringify(goals), "utf8");
  }
}


export function createNightclawDreamingSyncProviders(workspaceDir: string): DreamingSyncProviders {
  return {
    readFacts: () => {
      const facts: DreamingFact[] = [];
      const memoryPath = path.join(workspaceDir, "MEMORY.md");
      if (existsSync(memoryPath)) {
        const lines = readFileSync(memoryPath, "utf8").split(/\r?\n/u);
        for (const line of lines) {
          const text = line.trim();
          if (text) {
            facts.push({ id: `memory:${facts.length}`, text, updatedAt: Date.now() });
          }
        }
      }
      const memoryDir = path.join(workspaceDir, "memory");
      if (existsSync(memoryDir)) {
        for (const file of readdirSync(memoryDir)) {
          if (!file.endsWith(".md")) continue;
          const lines = readFileSync(path.join(memoryDir, file), "utf8").split(/\r?\n/u);
          for (const line of lines) {
            const text = line.trim();
            if (text) {
              facts.push({ id: `memory:${file}:${facts.length}`, text, updatedAt: Date.now() });
            }
          }
        }
      }
      return facts;
    },
    readCompletedCards: () => {
      const cardsPath = path.join(workspaceDir, "workboard-cards.json");
      if (!existsSync(cardsPath)) return [];
      try {
        const data = JSON.parse(readFileSync(cardsPath, "utf8"));
        if (Array.isArray(data)) return data;
        return [];
      } catch {
        return [];
      }
    },
    readUrgentGoals: () => {
      const goalsPath = path.join(workspaceDir, "goals.json");
      if (!existsSync(goalsPath)) return [];
      try {
        const data = JSON.parse(readFileSync(goalsPath, "utf8"));
        if (Array.isArray(data)) return data;
        return [];
      } catch {
        return [];
      }
    },
  };
}
