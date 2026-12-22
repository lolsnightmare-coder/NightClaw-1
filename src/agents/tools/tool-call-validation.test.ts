import { describe, expect, it } from "vitest";
import {
  formatToolError,
  isToolTimeoutError,
  normalizeToolTimeout,
  shouldRetryToolCall,
  validateToolCallArguments,
} from "./tool-call-validation.js";

describe("tool-call validation", () => {
  it("rejects missing args", () => {
    expect(validateToolCallArguments("read", null).ok).toBe(false);
    expect(validateToolCallArguments("read", "x").ok).toBe(false);
  });
  it("requires fields", () => {
    const r = validateToolCallArguments("read", {}, ["path"]);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("path");
  });
  it("accepts valid", () => {
    const r = validateToolCallArguments("read", { path: "a.ts" }, ["path"]);
    expect(r.ok).toBe(true);
  });
  it("normalizes timeout", () => {
    expect(normalizeToolTimeout(0)).toBe(30000);
    expect(normalizeToolTimeout(100)).toBe(100);
    expect(normalizeToolTimeout(999999999)).toBe(600000);
  });
  it("detects timeout", () => {
    expect(isToolTimeoutError(new Error("request timed out"))).toBe(true);
    expect(isToolTimeoutError(new Error("boom"))).toBe(false);
  });
  it("formats and retry", () => {
    expect(formatToolError("read", new Error("boom"))).toBe("read failed: boom");
    expect(shouldRetryToolCall(new Error("network down"), 0)).toBe(true);
    expect(shouldRetryToolCall(new Error("boom"), 2)).toBe(false);
  });
});