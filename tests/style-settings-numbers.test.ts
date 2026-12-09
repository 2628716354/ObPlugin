import { describe, expect, it } from "vitest";
import { parseNumericInput } from "../src/features/style-settings/core/numbers";

describe("parseNumericInput", () => {
  it.each([
    ["42", 42],
    ["3.14", 3.14],
    ["  42  ", 42],
    ["-7", -7],
    ["0", 0],
  ])("parses %s as %s", (input, expected) => {
    expect(parseNumericInput(input)).toBe(expected);
  });

  it.each(["", "   ", "abc", "NaN", "Infinity", "-Infinity"])(
    "returns null for invalid input %s",
    (input) => {
      expect(parseNumericInput(input)).toBeNull();
    },
  );
});
