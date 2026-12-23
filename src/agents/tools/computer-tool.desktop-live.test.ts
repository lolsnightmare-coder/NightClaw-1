import { describe, expect, it } from "vitest";
import { createComputerTool } from "./computer-tool.js";

describe("computer desktop state live prompt", () => {
  it("injects stubbed desktop state into the description", () => {
    const tool = createComputerTool({
      readDesktopState: () => ({
        screenWidth: 1280,
        screenHeight: 800,
        windows: [{ title: "Editor", active: true }],
        screenshotFrameId: "f1",
      }),
    } as any);
    expect(tool.description).toContain("1280x800");
    expect(tool.description).toContain("Editor");
  });

  it("marks state unknown when the reader fails", () => {
    const tool = createComputerTool({
      readDesktopState: () => {
        throw new Error("no display");
      },
    } as any);
    expect(tool.description).toContain("unknown");
  });
});
