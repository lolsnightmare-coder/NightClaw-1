import { describe, expect, it } from "vitest";
import { injectDesktopStateIntoPrompt } from "./desktop-prompt.js";

describe("desktop prompt injection", () => {
  it("includes desktop state and fresh screenshot rule", () => {
    const out = injectDesktopStateIntoPrompt("do task", {
      screenWidth: 1280,
      screenHeight: 800,
      screenshotFrameId: "f1",
    });
    expect(out).toContain("[Desktop state]");
    expect(out).toContain("f1");
    expect(out).toContain("fresh screenshot");
  });
});