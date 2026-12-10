import { describe, expect, it } from "vitest";
import { detectIndent } from "../src/features/style-settings/core/indent";

describe("detectIndent", () => {
  it("识别空格缩进与宽度", () => {
    expect(detectIndent("root:\n  a: 1\n  b: 2")).toMatchObject({ type: "space", amount: 2, indent: "  " });
  });

  it("识别 tab 缩进", () => {
    expect(detectIndent("root:\n\ta: 1\n\tb: 2")).toMatchObject({ type: "tab", amount: 1, indent: "\t" });
  });

  it("忽略对齐用的单个空格", () => {
    expect(detectIndent("a: 1\n b: 2\n    c: 3\n    d: 4")).toMatchObject({
      type: "space",
      amount: 4,
    });
  });

  it("没有缩进时返回空缩进", () => {
    expect(detectIndent("a: 1\nb: 2")).toMatchObject({ amount: 0, indent: "" });
  });
});
