import { describe, expect, it } from "vitest";
import {
  classifyGroupScope,
  classifySettingScope,
  groupSettingsByScope,
  groupTitle,
} from "../src/features/style-settings/core/scope";
import { SettingType } from "../src/features/style-settings/core/types";
import type { Heading, StyleSection, StyleSetting } from "../src/features/style-settings/core/types";

function color(id: string, title: string, extra: Record<string, unknown> = {}): StyleSetting {
  return {
    id,
    type: SettingType.VARIABLE_COLOR,
    title,
    format: "hex",
    default: "#ffffff",
    ...extra,
  } as unknown as StyleSetting;
}

function heading(level: number, title: string): Heading {
  return { id: `h-${title}`, type: SettingType.HEADING, title, level } as Heading;
}

describe("classifySettingScope", () => {
  it("标题 / 高亮 / callout / 代码 / 表格等归入内容预览", () => {
    for (const [id, title] of [
      ["h1-color", "一级标题"],
      ["callout-bg", "提示框背景"],
      ["text-highlight", "高亮"],
      ["code-block-bg", "代码块"],
      ["table-border", "表格"],
    ]) {
      expect(classifySettingScope(color(id, title)), `${id}/${title}`).toBe("content");
    }
  });

  it("背景 / 侧栏 / 强调色 / 字体等归入界面", () => {
    for (const [id, title] of [
      ["background-primary", "主背景"],
      ["sidebar-width", "侧栏宽度"],
      ["interactive-accent", "强调色"],
      ["font-size", "字体大小"],
    ]) {
      expect(classifySettingScope(color(id, title)), `${id}/${title}`).toBe("interface");
    }
  });

  it("同时命中两类词时按内容优先", () => {
    expect(classifySettingScope(color("h1-accent", "标题强调色"))).toBe("content");
  });

  it("无法判断时保守归入界面", () => {
    expect(classifySettingScope(color("mystery-var", "未知设置"))).toBe("interface");
  });

  it("多语言标题也参与判断", () => {
    expect(classifySettingScope(color("x-1", "Unknown", { "title.zh": "代码块颜色" }))).toBe("content");
  });
});

describe("classifyGroupScope", () => {
  it("按叶子项多数投票", () => {
    const items = [
      color("h1-color", "标题"),
      color("h2-color", "标题"),
      color("background-primary", "背景"),
    ];
    expect(classifyGroupScope(items, [])).toBe("content");
  });

  it("平票时用 heading 链判断", () => {
    const items = [color("h1-color", "标题"), color("bg-main", "背景")];
    expect(classifyGroupScope(items, ["代码块设置"])).toBe("content");
    expect(classifyGroupScope(items, ["界面外观"])).toBe("interface");
  });

  it("只有说明文字时不算票", () => {
    const info = { id: "info", type: SettingType.INFO_TEXT, title: "说明" } as StyleSetting;
    expect(classifyGroupScope([info], ["标题"])).toBe("content");
  });
});

describe("groupSettingsByScope", () => {
  const sections: StyleSection[] = [
    {
      id: "theme",
      name: "My Theme",
      collapsed: false,
      settings: [
        heading(1, "外观"),
        color("background-primary", "背景"),
        color("sidebar-bg", "侧栏"),
        heading(2, "标题颜色"),
        color("h1-color", "一级标题"),
        color("h2-color", "二级标题"),
        heading(2, "代码"),
        color("code-bg", "代码块"),
      ],
    },
  ];

  it("拆成两大块并保留主题与 heading 链", () => {
    const grouped = groupSettingsByScope(sections);
    expect(grouped.interface).toHaveLength(1);
    expect(grouped.content).toHaveLength(2);
    expect(grouped.interface[0].sectionName).toBe("My Theme");
    expect(grouped.interface[0].headingPath).toEqual(["外观"]);
    expect(grouped.interface[0].settings.map((s) => s.id)).toEqual([
      "background-primary", "sidebar-bg",
    ]);
    expect(grouped.content[0].headingPath).toEqual(["外观", "标题颜色"]);
    expect(grouped.content[1].headingPath).toEqual(["外观", "代码"]);
  });

  it("没有 heading 的设置项用主题名作小节标题", () => {
    const grouped = groupSettingsByScope([
      { id: "snippet", name: "片段 A", collapsed: false, settings: [color("h1-color", "标题")] },
    ]);
    expect(groupTitle(grouped.content[0])).toBe("片段 A");
  });

  it("key 在同一主题内唯一", () => {
    const grouped = groupSettingsByScope([
      {
        id: "theme",
        name: "T",
        collapsed: false,
        settings: [heading(1, "A"), color("h1-color", "标题"), heading(1, "B"), color("h2-color", "标题")],
      },
    ]);
    const keys = [...grouped.interface, ...grouped.content].map((g) => g.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("空主题不产生分组", () => {
    expect(groupSettingsByScope([])).toEqual({ interface: [], content: [] });
  });
});
