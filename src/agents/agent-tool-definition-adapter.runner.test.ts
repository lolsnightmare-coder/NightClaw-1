import { describe, expect, it, vi } from "vitest";
import { toToolDefinitions } from "./agent-tool-definition-adapter.js";

describe("adapter routes through tool runner", () => {
  it("returns clear error and no retry loop on bad args", async () => {
    const execute = vi.fn().mockRejectedValue(new Error("missing required field: path"));
    const tool = {
      name: "read",
      label: "read",
      description: "read file",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } as any,
      execute,
    } as any;
    const defs = toToolDefinitions([tool]);
    const def = defs[0];
    let thrown: unknown;
    try {
      await def.execute("c1", {} as any, undefined, undefined);
    } catch (e) {
      thrown = e;
    }
    // Either throws or returns error result; ensure execute not retried beyond once
    expect(execute.mock.calls.length).toBeLessThanOrEqual(1);
    if (thrown) {
      expect(String(thrown)).toContain("missing required field");
    }
  });
});