import { describe, expect, it } from "vitest";
import {
  NightclawResourceGuard,
  parseLinuxMemInfo,
  resolveNightclawMemoryBudget,
} from "./nightclaw-resource-guard.js";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("nightclaw resource guard", () => {
  it("serializes heavy jobs so only one runs at a time", async () => {
    const guard = new NightclawResourceGuard();
    const events: string[] = [];
    const gate = deferred();
    const first = guard.runHeavyJob({ kind: "model-load", priority: "owner" }, async () => {
      events.push("start-1");
      await gate.promise;
      events.push("end-1");
      return 1;
    });
    const second = guard.runHeavyJob({ kind: "full-build", priority: "owner" }, async () => {
      events.push("start-2");
      return 2;
    });
    await Promise.resolve();
    expect(guard.current()?.kind).toBe("model-load");
    expect(guard.pending()).toBe(1);
    gate.resolve();
    expect(await Promise.all([first, second])).toEqual([1, 2]);
    expect(events).toEqual(["start-1", "end-1", "start-2"]);
    expect(guard.current()).toBeUndefined();
  });

  it("lets foreground owner work cut ahead of queued scheduled work", async () => {
    const guard = new NightclawResourceGuard();
    const order: string[] = [];
    const gate = deferred();
    const running = guard.runHeavyJob({ kind: "heretic", priority: "owner" }, async () => {
      order.push("running");
      await gate.promise;
    });
    const scheduled = guard.runHeavyJob({ kind: "full-build", priority: "scheduled" }, async () => {
      order.push("scheduled");
    });
    const owner = guard.runHeavyJob({ kind: "model-download", priority: "owner" }, async () => {
      order.push("owner");
    });
    gate.resolve();
    await Promise.all([running, scheduled, owner]);
    expect(order).toEqual(["running", "owner", "scheduled"]);
  });

  it("makes scheduled work yield while the owner is active", async () => {
    const guard = new NightclawResourceGuard({ isOwnerActive: () => true });
    await expect(
      guard.runHeavyJob({ kind: "full-build", priority: "scheduled" }, async () => "built"),
    ).rejects.toThrow(/yields to owner activity/);
  });

  it("reduces the model budget on 4 GB Linux hosts with under 2 GB swap", () => {
    const meminfo = parseLinuxMemInfo("MemTotal:  3900000 kB\nSwapTotal: 1048576 kB\n");
    expect(meminfo).toEqual({ totalMemMiB: 3809, swapTotalMiB: 1024 });
    const budget = resolveNightclawMemoryBudget({
      platform: "linux",
      totalMemMiB: 3900,
      swapTotalMiB: 1024,
      configuredPeakMiB: 3072,
    });
    expect(budget.peakMiB).toBe(2400);
    expect(budget.reduced).toBe(true);
    expect(budget.warning).toContain("under 2 GB of swap");
  });

  it("keeps the full budget with enough swap, on larger hosts, and on non-Linux", () => {
    expect(
      resolveNightclawMemoryBudget({ platform: "linux", totalMemMiB: 3900, swapTotalMiB: 4096 })
        .peakMiB,
    ).toBe(3072);
    expect(
      resolveNightclawMemoryBudget({ platform: "linux", totalMemMiB: 8192, swapTotalMiB: 0 }).peakMiB,
    ).toBe(3072);
    expect(
      resolveNightclawMemoryBudget({ platform: "darwin", totalMemMiB: 4096, swapTotalMiB: 0 }).peakMiB,
    ).toBe(3072);
  });
});
