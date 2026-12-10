import { describe, expect, it } from "vitest";
import {
  generateColorVariables,
  generateGradientVariables,
  safeNum,
  safeRound,
} from "../src/features/style-settings/core/colors";
import { parseColor } from "../src/features/style-settings/core/color";

describe("safeRound", () => {
  it("returns 0 for NaN and rounds decimals", () => {
    expect(safeRound(Number.NaN)).toBe(0);
    expect(safeRound(3.7)).toBe(4);
    expect(safeRound(3.2)).toBe(3);
  });
});

describe("safeNum", () => {
  it("returns 0 for NaN and passes valid numbers through", () => {
    expect(safeNum(Number.NaN)).toBe(0);
    expect(safeNum(0.5)).toBe(0.5);
  });
});

describe("generateColorVariables", () => {
  it("returns hex output for valid colors", () => {
    expect(generateColorVariables("test", "hex", "#ff0000", false)).toEqual([
      { key: "test", value: "#ff0000" },
    ]);
  });

  it("returns empty array for unparseable colors", () => {
    expect(generateColorVariables("test", "hex", "notacolor", false)).toEqual([]);
  });

  it("rounds rgb-values and rgb-split output to integers", () => {
    const values = generateColorVariables("test", "rgb-values", "#336699", false);
    expect(values).toHaveLength(1);
    expect(values[0].value).toMatch(/^\d+, \d+, \d+$/);

    const split = Object.fromEntries(
      generateColorVariables("test", "rgb-split", "#336699", false).map((kv) => [kv.key, kv.value]),
    );
    expect(split["test-r"]).toMatch(/^\d+$/);
    expect(split["test-g"]).toMatch(/^\d+$/);
    expect(split["test-b"]).toMatch(/^\d+$/);
  });

  it("does not emit NaN in hsl-values output", () => {
    const values = generateColorVariables("test", "hsl-values", "#ff0000", false);
    expect(values).toHaveLength(1);
    expect(values[0].value).not.toMatch(/NaN/i);
  });

  // 以下断言取自替换前 chroma-js 3.3.0 的真实输出，防止自研实现悄悄改变主题外观
  it("matches chroma-js css() output across input formats", () => {
    const cases: Array<[string, string]> = [
      ["#336699", "rgb(51 102 153)"],
      ["#fff", "rgb(255 255 255)"],
      ["rgba(10,20,30,0.5)", "rgb(10 20 30 / 0.5)"],
      ["rgb(10 20 30 / 50%)", "rgb(10 20 30 / 0.5)"],
      ["hsla(210,50%,40%,0.25)", "rgb(51 102 153 / 0.25)"],
      ["rebeccapurple", "rgb(102 51 153)"],
      ["transparent", "rgb(0 0 0 / 0)"],
    ];
    for (const [input, expected] of cases) {
      expect(generateColorVariables("test", "rgb", input)[0]?.value).toBe(expected);
    }
  });

  it("matches chroma-js css('hsl') output including alpha", () => {
    expect(generateColorVariables("test", "hsl", "#336699")[0]?.value).toBe("hsl(210deg 50% 40%)");
    expect(generateColorVariables("test", "hsl", "#0000")[0]?.value).toBe("hsl(0deg 0% 0% / 0)");
    expect(generateColorVariables("test", "hsl", "#ff000080")[0]?.value).toBe(
      "hsl(0deg 100% 50% / 0.5019607843137255)",
    );
    expect(generateColorVariables("test", "hsl", "rgb(10, 20, 30)")[0]?.value).toBe(
      "hsl(210deg 50% 7.84%)",
    );
  });

  it("rejects var() and malformed colors like chroma-js did", () => {
    expect(generateColorVariables("test", "rgb", "var(--accent)")).toEqual([]);
    expect(generateColorVariables("test", "rgb", "#12345")).toEqual([]);
    expect(parseColor("rgb(1 2 3 / none)")).toBeNull();
  });

  it("matches chroma-js gradient scale output", () => {
    expect(generateGradientVariables("g", "#ff0000", "#0000ff", "rgb", 25, 2)).toEqual([
      { key: "g-00", value: "rgb(255 0 0)" },
      { key: "g-25", value: "rgb(191 0 64)" },
      { key: "g-50", value: "rgb(128 0 128)" },
      { key: "g-75", value: "rgb(64 0 191)" },
      { key: "g-100", value: "rgb(0 0 255)" },
    ]);
  });

  it("interpolates alpha across a gradient", () => {
    expect(generateGradientVariables("g", "#0000", "#ffff", "rgb", 50)).toEqual([
      { key: "g-0", value: "rgb(0 0 0 / 0)" },
      { key: "g-50", value: "rgb(128 128 128 / 0.5)" },
      { key: "g-100", value: "rgb(255 255 255)" },
    ]);
  });
});
