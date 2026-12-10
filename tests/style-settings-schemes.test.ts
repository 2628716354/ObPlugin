import { describe, expect, it } from "vitest";
import {
  createSchemeId,
  findSchemeForValues,
  isSchemeOptionValue,
  isSchemeSelector,
  normalizeSchemes,
  parseSchemeValues,
  sameValues,
  sanitizeSettingValues,
  schemeIdFromOption,
  schemeOptionValue,
  type StyleScheme,
} from "../src/features/style-settings/core/schemes";
import { SettingType } from "../src/features/style-settings/core/types";
import type { StyleSetting } from "../src/features/style-settings/core/types";

function select(id: string, title: string, extra: Record<string, unknown> = {}): StyleSetting {
  return {
    id,
    type: SettingType.CLASS_SELECT,
    title,
    allowEmpty: false,
    options: [],
    ...extra,
  } as unknown as StyleSetting;
}

function scheme(id: string, values: Record<string, string | number | boolean>): StyleScheme {
  return { id, name: `方案 ${id}`, values, createdAt: 0 };
}

describe("isSchemeSelector", () => {
  it("识别主题里的整体配色下拉", () => {
    expect(isSchemeSelector(select("color-scheme-options", "Color palette"))).toBe(true);
    expect(isSchemeSelector(select("theme-palette", "Palette"))).toBe(true);
    expect(
      isSchemeSelector(select("anything", "Whatever", { "title.zh": "整体配色选择" })),
    ).toBe(true);
  });

  it("不把普通下拉当成整体配色", () => {
    expect(
      isSchemeSelector(
        select("folder-style-change-options-colorful-subfolder", "Folder style"),
      ),
    ).toBe(false);
    expect(isSchemeSelector({ ...select("x", "X"), type: SettingType.VARIABLE_TEXT })).toBe(false);
  });
});

describe("方案选项值", () => {
  it("前缀可往返，且不会和 body class 撞", () => {
    const value = schemeOptionValue("scheme-abc");
    expect(isSchemeOptionValue(value)).toBe(true);
    expect(schemeIdFromOption(value)).toBe("scheme-abc");
    expect(schemeIdFromOption("color-scheme-options-default")).toBeNull();
    expect(isSchemeOptionValue("color-scheme-options-default")).toBe(false);
  });
});

describe("findSchemeForValues", () => {
  const schemes = [scheme("a", { "s@@x": 1, "s@@y": "red" }), scheme("b", { "s@@x": 2 })];

  it("全部键值一致才算命中", () => {
    expect(findSchemeForValues({ "s@@x": 1, "s@@y": "red" }, schemes)?.id).toBe("a");
    expect(findSchemeForValues({ "s@@x": 1 }, schemes)).toBeNull();
    expect(findSchemeForValues({ "s@@x": 2, "s@@y": "red" }, schemes)).toBeNull();
  });

  it("空对象与空方案不相等（键数一致但缺值也会判否）", () => {
    expect(sameValues({}, {})).toBe(true);
    expect(findSchemeForValues({}, schemes)).toBeNull();
  });
});

describe("normalizeSchemes", () => {
  it("过滤坏条目、重复 id 与非法值", () => {
    const result = normalizeSchemes([
      { id: "a", name: " 我的配色 ", values: { "s@@x": "#fff", "s@@bad": { a: 1 } }, createdAt: 1 },
      { id: "a", name: "重复", values: { "s@@x": 1 } },
      { id: "", name: "无 id", values: { "s@@x": 1 } },
      { id: "b", name: "无值", values: {} },
      { id: "c", name: "非标量", values: { "s@@x": null } },
      "garbage",
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: "a", name: "我的配色", createdAt: 1 });
    expect(result[0].values).toEqual({ "s@@x": "#fff" });
  });

  it("非数组返回空列表", () => {
    expect(normalizeSchemes(undefined)).toEqual([]);
    expect(normalizeSchemes({})).toEqual([]);
  });
});

describe("sanitizeSettingValues", () => {
  it("只保留 section@@setting 的标量", () => {
    expect(
      sanitizeSettingValues({
        "s@@a": 1,
        "s@@b": true,
        "s@@c": "#fff",
        "s@@d": null,
        "s@@e": [1],
        "no-separator": 1,
        "": 1,
        "s@@f": Number.NaN,
      }),
    ).toEqual({ "s@@a": 1, "s@@b": true, "s@@c": "#fff" });
  });
});

describe("parseSchemeValues（编辑方案 JSON）", () => {
  it("解析并过滤出合法标量", () => {
    expect(
      parseSchemeValues('{"s@@a":"#fff","s@@b":2,"s@@c":false,"s@@bad":{}}'),
    ).toEqual({ "s@@a": "#fff", "s@@b": 2, "s@@c": false });
  });

  it("坏 JSON、非对象与空快照都报错", () => {
    expect(() => parseSchemeValues("{oops")).toThrow(/JSON 格式/);
    expect(() => parseSchemeValues("[1,2]")).toThrow(/对象/);
    expect(() => parseSchemeValues('{"no-separator":1}')).toThrow(/至少/);
  });
});

describe("createSchemeId", () => {
  it("不与已有 id 冲突", () => {
    const existing = [{ id: createSchemeId([]), name: "x", values: { "s@@a": 1 }, createdAt: 0 }];
    expect(createSchemeId(existing)).not.toBe(existing[0].id);
  });
});
