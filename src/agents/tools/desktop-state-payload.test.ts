import { describe, expect, it } from "vitest";
import { buildDesktopStatePayload, formatDesktopStateForModel } from "./desktop-state-payload.js";

describe("desktop state payload", () => {
  it("includes screen, windows, cursor, coordinates", () => {
    const p = buildDesktopStatePayload({
      screenWidth: 1920,
      screenHeight: 1080,
      activeWindowRef: "w1",
      windows: [{ windowRef: "w1", title: "Editor", active: true }],
      cursor: { x: 10, y: 20 },
      screenshotFrameId: "frame-1",
    });
    expect(p.screen).toEqual({ width: 1920, height: 1080 });
    expect(p.activeWindow?.title).toBe("Editor");
    expect(p.cursor).toEqual({ x: 10, y: 20 });
    expect(p.coordinates).toBe("screen-pixels");
    expect(p.requiresFreshScreenshot).toBe(true);
    const text = formatDesktopStateForModel(p);
    expect(text).toContain("frame-1");
  });
});