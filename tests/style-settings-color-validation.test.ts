import { describe, expect, it } from "vitest";
import { isValidColor, isValidSavedColor } from "../src/features/style-settings/core/colors";

describe("isValidColor", () => {
  it("accepts hex / rgb / hsl prefixes", () => {
    expect(isValidColor("#ff00ff")).toBe(true);
    expect(isValidColor("rgb(0, 0, 0)")).toBe(true);
    expect(isValidColor("hsl(0, 100%, 50%)")).toBe(true);
  });

  it("rejects non-color strings", () => {
    expect(isValidColor("banana")).toBe(false);
  });
});

describe("isValidSavedColor", () => {
  it("accepts parseable colors", () => {
    expect(isValidSavedColor("#00ff00")).toBe(true);
    expect(isValidSavedColor("rgb(10, 20, 30)")).toBe(true);
  });

  it("rejects NaN-containing strings", () => {
    expect(isValidSavedColor("#NANNANNAN")).toBe(false);
    expect(isValidSavedColor("rgb(NaN, NaN, NaN)")).toBe(false);
  });

  it("rejects non-color strings", () => {
    expect(isValidSavedColor("not-a-color")).toBe(false);
  });
});
