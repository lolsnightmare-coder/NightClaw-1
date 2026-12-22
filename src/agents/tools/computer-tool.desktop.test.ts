import { describe, expect, it } from "vitest";
import { buildComputerToolDescription, computerActResultText } from "./computer-tool.js";

describe("computer desktop state in live prompt/result", () => {
  it("includes desktop fields in description", () => {
    const out = buildComputerToolDescription();
    expect(out).toContain("full screen size");
    expect(out).toContain("active window");
    expect(out).toContain("window list with refs");
    expect(out).toContain("cursor position");
    expect(out).toContain("screen-pixel coordinate space");
  });
  it("includes desktop payload and fresh screenshot rule in result text", () => {
    const out = computerActResultText("click", {
      ok: true,
      cursorX: 10,
      cursorY: 20,
      observation: { kind: "screen", width: 1280, height: 800, observationId: "f1" },
    } as any);
    expect(out).toContain("[Desktop state]");
    expect(out).toContain("screen=1280x800");
    expect(out).toContain("cursor=10,20");
    expect(out).toContain("fresh screenshot");
  });
});