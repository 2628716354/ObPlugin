import { describe, expect, it } from "vitest";
import {
  generateColorVariables,
  safeNum,
  safeRound,
} from "../src/features/style-settings/core/colors";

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
});
