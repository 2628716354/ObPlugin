import { describe, expect, it } from "vitest";
import {
  collectThemePalettes,
  isThemePaletteActive,
  paletteEntries,
  usableOptions,
  type PaletteEntry,
} from "../src/features/style-settings/core/palettes";
import { SettingType } from "../src/features/style-settings/core/types";
import type { StyleSection, StyleSetting } from "../src/features/style-settings/core/types";
import type { StyleScheme } from "../src/features/style-settings/core/schemes";

function section(name: string, id: string, settings: StyleSetting[]): StyleSection {
  return { name, id, collapsed: false, settings };
}

function classSelect(
  id: string,
  title: string,
  options: unknown[],
  extra: Record<string, unknown> = {},
): StyleSetting {
  return {
    id,
    type: SettingType.CLASS_SELECT,
    title,
    allowEmpty: false,
    options,
    ...extra,
  } as unknown as StyleSetting;
}

function scheme(id: string, name: string, createdAt: number): StyleScheme {
  return { id, name, values: { "s@@x": 1 }, createdAt };
}

const blueSection = section("Blue Topaz Theme", "blue", [
  classSelect("color-scheme-options", "整体配色选择", [
    { label: "Default", value: "default" },
    { label: "Avocado", value: "avocado" },
    { label: "=↓ 社区配色 ↓=", value: null },
    { label: "Pink", value: "pink" },
  ]),
]);

describe("usableOptions", () => {
  it("字符串选项直接用，value:null / 空值当分组标题丢掉", () => {
    expect(
      usableOptions([
        "plain",
        { label: "A", value: "a" },
        { label: "分隔", value: null },
        { label: "空", value: "" },
        { label: "", value: "b" },
      ] as never),
    ).toEqual([
      { label: "plain", value: "plain" },
      { label: "A", value: "a" },
      { label: "b", value: "b" },
    ]);
  });

  it("undefined 当空列表", () => {
    expect(usableOptions(undefined)).toEqual([]);
  });
});

describe("collectThemePalettes", () => {
  it("只取配色下拉，跳过分组标题，保留主题名", () => {
    const palettes = collectThemePalettes([
      blueSection,
      section("Other", "other", [
        classSelect("folder-style-change-options-colorful", "文件夹样式", ["red", "blue"]),
      ]),
    ]);
    expect(palettes.map((p) => p.name)).toEqual(["Default", "Avocado", "Pink"]);
    expect(palettes[0]).toMatchObject({
      sectionId: "blue",
      settingId: "color-scheme-options",
      kind: "class",
      value: "default",
      from: "Blue Topaz Theme",
    });
    // id 唯一（用选项序号，不用值，避免奇怪字符）
    expect(new Set(palettes.map((p) => p.id)).size).toBe(palettes.length);
  });

  it("文件夹调色板不是整体配色，不能混进主题配色 tab", () => {
    const palettes = collectThemePalettes([
      blueSection,
      section("Blue Topaz Theme", "blue", [
        classSelect("folder-colorful-palette", "Folder Color Palette", [
          "Style 2 (low transparency)",
          "Custom",
        ]),
      ]),
    ]);
    // 只有整体配色下拉的 3 项，文件夹调色板的 Style 2 / Custom 不出现
    expect(palettes.map((p) => p.name)).toEqual(["Default", "Avocado", "Pink"]);
  });

  it("allowEmpty 的下拉补一条「不套用」，variable-select 标成变量", () => {
    const palettes = collectThemePalettes([
      section("Theme", "t", [
        classSelect("scheme-a", "配色", ["one"], { allowEmpty: true }),
        {
          id: "palette-b",
          type: SettingType.VARIABLE_SELECT,
          title: "配色",
          default: "one",
          options: [{ label: "One", value: "one" }],
        } as unknown as StyleSetting,
      ]),
    ]);
    expect(palettes.map((p) => [p.name, p.value, p.kind])).toEqual([
      ["默认（不套用配色）", "none", "class"],
      ["one", "one", "class"],
      ["One", "one", "variable"],
    ]);
  });

  it("没有配色下拉时返回空数组", () => {
    expect(collectThemePalettes([])).toEqual([]);
    expect(collectThemePalettes([section("X", "x", [])])).toEqual([]);
  });
});

describe("paletteEntries", () => {
  it("我的方案排在主题之前，且新的在前", () => {
    const entries = paletteEntries([blueSection], [
      scheme("old", "旧方案", 1),
      scheme("new", "新方案", 2),
    ]);
    expect(entries.map((e) => [e.name, e.source])).toEqual([
      ["新方案", "custom"],
      ["旧方案", "custom"],
      ["Default", "theme"],
      ["Avocado", "theme"],
      ["Pink", "theme"],
    ]);
    expect(entries[0].values).toEqual({ "s@@x": 1 });
    expect(entries[2].setting).toEqual({
      sectionId: "blue",
      settingId: "color-scheme-options",
      value: "default",
      kind: "class",
    });
  });
});

describe("isThemePaletteActive", () => {
  const themeEntry = paletteEntries([blueSection], [])[0] as PaletteEntry;

  it("值相同且当前不是某个我的方案时命中", () => {
    expect(isThemePaletteActive(themeEntry, { "blue@@color-scheme-options": "default" }, null)).toBe(
      true,
    );
    expect(isThemePaletteActive(themeEntry, { "blue@@color-scheme-options": "pink" }, null)).toBe(
      false,
    );
  });

  it("我的方案优先：它通常也含同一个配色值，不能让两行同时点亮", () => {
    expect(
      isThemePaletteActive(themeEntry, { "blue@@color-scheme-options": "default" }, "scheme-1"),
    ).toBe(false);
  });

  it("我的方案行永远不算主题项", () => {
    const custom = paletteEntries([], [scheme("a", "A", 1)])[0];
    expect(isThemePaletteActive(custom, { "s@@x": 1 }, null)).toBe(false);
  });
});
