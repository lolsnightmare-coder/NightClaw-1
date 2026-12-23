import { describe, expect, it } from "vitest";
import { __ncAlias, normalizeComputerTypeText, verifyAndRepairTypedText } from "./tool-search.js";

describe("nightclaw typing text normalization", () => {
  it("ends every line with a newline", () => {
    const lines = Array.from({ length: 8 }, (_, i) => `line ${i + 1}`);
    const out = normalizeComputerTypeText(lines.join("\n"));
    for (const line of lines) {
      expect(out).toContain(`${line}\n`);
    }
    expect(out.endsWith("\n")).toBe(true);
  });

  it("does not place Escape before Return in normalized type text", () => {
    const input = "a\nb\nc\nd\ne\nf\ng\nh";
    const out = normalizeComputerTypeText(input);
    expect(out).not.toMatch(/\u001b\r/);
    expect(out).not.toMatch(/\u001b\n/);
  });

  it("detects and repairs a lost Return", () => {
    const sent = "a\nb\nc\nd\ne\nf\ng\nh";
    const observed = "a\nb\ncd\ne\nf\ng\nh"; // c and d joined
    const res = verifyAndRepairTypedText(sent, observed);
    expect(res.ok).toBe(false);
    expect(res.repaired).toContain("c\nd");
  });

  it("normalizes a computer type call on the live path", () => {
    __ncAlias({ id: "openclaw:core:computer", input: { action: "screenshot" } });
    const call = { id: "openclaw:core:computer", input: { action: "type", text: "x\ny" } };
    const result = __ncAlias(call);
    expect(result.input.text).toContain("x\n");
    expect(result.input.text).toContain("y\n");
  });
});
