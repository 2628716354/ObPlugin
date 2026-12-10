import { describe, expect, it } from "vitest";
import { buildThemeKeysText, collectThemeKeys } from "../src/features/style-settings/core/keys";
import { SettingType } from "../src/features/style-settings/core/types";
import type { StyleSection } from "../src/features/style-settings/core/types";

const sections: StyleSection[] = [
  {
    name: "界面 Interface",
    id: "interface",
    collapsed: false,
    settings: [
      { id: "heading-1", type: SettingType.HEADING, title: "配色", level: 1 },
      {
        id: "color-scheme-options",
        type: SettingType.CLASS_SELECT,
        title: "整体配色选择",
        allowEmpty: false,
        options: [
          { label: "默认", value: "default" },
          { label: "分组标题", value: null as unknown as string },
          "plain",
        ],
      },
      {
        id: "accent-color",
        type: SettingType.VARIABLE_COLOR,
        title: "强调色",
        default: "#7f6df2",
        format: "hex",
      },
      {
        id: "accent-text",
        type: SettingType.VARIABLE_THEMED_COLOR,
        title: "强调文字",
        "default-light": "#8a5cf5",
        "default-dark": "#a68bff",
        format: "hex",
      },
      {
        id: "radius",
        type: SettingType.VARIABLE_NUMBER_SLIDER,
        title: "圆角",
        default: 8,
        min: 0,
        max: 24,
        step: 2,
      },
      { id: "note", type: SettingType.INFO_TEXT, title: "说明文字" },
    ],
  },
];

describe("当前主题 Key 清单", () => {
  it("跳过标题与说明，键用 分类@@设置 形式", () => {
    const keys = collectThemeKeys(sections, {});
    const ids = keys.map((entry) => entry.key);
    expect(ids).toContain("interface@@color-scheme-options");
    expect(ids).toContain("interface@@accent-color");
    expect(ids.some((key) => key.includes("heading-1"))).toBe(false);
    expect(ids.some((key) => key.includes("@@note"))).toBe(false);
  });

  it("双色项拆成浅色 / 深色两个键", () => {
    const keys = collectThemeKeys(sections, { "interface@@accent-text@@dark": "#000000" });
    const light = keys.find((entry) => entry.key === "interface@@accent-text@@light");
    const dark = keys.find((entry) => entry.key === "interface@@accent-text@@dark");
    expect(light?.current).toBe("#8a5cf5");
    expect(dark?.current).toBe("#000000");
  });

  it("下拉选项跳过 value 为 null 的分组标题，并标出整体配色下拉", () => {
    const keys = collectThemeKeys(sections, {});
    const entry = keys.find((item) => item.key === "interface@@color-scheme-options");
    expect(entry?.options.map((option) => option.value)).toEqual(["default", "plain"]);
    expect(entry?.scheme).toBe(true);
  });

  it("没保存过的项回落到主题默认值，并带范围 / 颜色格式", () => {
    const keys = collectThemeKeys(sections, {});
    const accent = keys.find((entry) => entry.key === "interface@@accent-color");
    const radius = keys.find((entry) => entry.key === "interface@@radius");
    expect(accent?.current).toBe("#7f6df2");
    expect(accent?.format).toBe("hex");
    expect(radius?.range).toEqual({ min: 0, max: 24, step: 2 });
  });

  it("输出文本含给 AI 的格式说明与真实 key", () => {
    const { text, count, sectionCount } = buildThemeKeysText(sections, {});
    expect(count).toBeGreaterThan(0);
    expect(sectionCount).toBe(1);
    expect(text).toContain('{"name":"方案名","values":{"分类ID@@设置ID": 值}}');
    expect(text).toContain("key 只能来自下面清单");
    expect(text).toContain("interface@@accent-color");
    expect(text).toContain("### 界面 Interface（interface）");
  });

  it("选项过多时截断并注明剩余数量", () => {
    const many: StyleSection[] = [
      {
        name: "S",
        id: "s",
        collapsed: false,
        settings: [
          {
            id: "pick",
            type: SettingType.VARIABLE_SELECT,
            title: "很多选项",
            default: "v0",
            options: Array.from({ length: 55 }, (_, i) => `v${i}`),
          },
        ],
      },
    ];
    const entry = collectThemeKeys(many, {})[0];
    expect(entry.options).toHaveLength(40);
    expect(entry.optionCount).toBe(55);
    expect(buildThemeKeysText(many, {}).text).toContain("另 15 项");
  });
});
