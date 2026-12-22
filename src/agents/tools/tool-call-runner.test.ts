import { describe, expect, it, vi } from "vitest";
import { runToolWithValidation } from "./tool-call-runner.js";

describe("tool-call runner", () => {
  it("fails clearly on missing fields", async () => {
    const tool = { name: "read", execute: vi.fn() };
    const r = await runToolWithValidation(tool, "c1", {}, ["path"]);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("path");
    expect(tool.execute).not.toHaveBeenCalled();
  });
  it("retries and succeeds", async () => {
    const execute = vi
      .fn()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce("ok");
    const tool = { name: "read", execute };
    const r = await runToolWithValidation(tool, "c2", { path: "a.ts" }, ["path"], 2);
    expect(r.ok).toBe(true);
    expect(r.result).toBe("ok");
    expect(execute).toHaveBeenCalledTimes(2);
  });
  it("does not repeat bad call on non-retryable failure", async () => {
    const execute = vi.fn().mockRejectedValue(new Error("boom"));
    const tool = { name: "read", execute };
    const r = await runToolWithValidation(tool, "c3", { path: "a.ts" }, ["path"], 2);
    expect(r.ok).toBe(false);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});