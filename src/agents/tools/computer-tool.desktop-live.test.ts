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

  it("refreshes desktop state on each description read", () => {
    let n = 0;
    const tool = createComputerTool({
      readDesktopState: () => {
        n += 1;
        return {
          screenWidth: n === 1 ? 100 : 200,
          screenHeight: n === 1 ? 100 : 200,
          windows: [{ title: n === 1 ? "First" : "Second", active: true }],
        };
      },
    } as any);
    const first = tool.description;
    const second = tool.description;
    expect(first).toContain("First");
    expect(second).toContain("Second");
  });
});
