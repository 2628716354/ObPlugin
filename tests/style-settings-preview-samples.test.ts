import { describe, expect, it } from "vitest";
import { buildPreviewMarkdown, sampleForGroup } from "../src/features/style-settings/core/preview-samples";
import { groupSettingsByScope } from "../src/features/style-settings/core/scope";
import { SettingType, type StyleSection } from "../src/features/style-settings/core/types";

function sectionsWith(headings: Array<[number, string]>, ids: string[]): StyleSection[] {
  return [
    {
      id: "blue-topaz",
      name: "Blue Topaz Theme",
      collapsed: true,
      settings: [
        ...headings.map(([level, title], index) => ({
          id: `heading-${index}`,
          type: SettingType.HEADING,
          level,
          title,
        })),
        ...ids.map((id) => ({ id, type: SettingType.VARIABLE_TEXT, title: id, default: "" })),
      ],
    } as unknown as StyleSection,
  ];
}

describe("预览用例生成", () => {
  it("保留基础示例，按内容分组的原标题（含序号）追加用例", () => {
    const sections = [
      {
        id: "blue-topaz",
        name: "Blue Topaz Theme",
        collapsed: true,
        settings: [
          { id: "h-heading", type: SettingType.HEADING, level: 1, title: "2.2.3 文内标题（H1-H6）" },
          { id: "h3-size", type: SettingType.VARIABLE_TEXT, title: "H3 字号", default: "" },
          { id: "h1-heading", type: SettingType.HEADING, level: 2, title: "2.2.3.1 Header 1" },
          { id: "h1-size", type: SettingType.VARIABLE_TEXT, title: "H1 字号", default: "" },
        ],
      },
    ] as unknown as StyleSection[];
    const markdown = buildPreviewMarkdown(sections);
    expect(markdown).toContain("# 把重要的内容留下来");
    expect(markdown).toContain("**2.2.3 文内标题（H1-H6）**");
    expect(markdown).toContain("**2.2.3.1 Header 1**");
    expect(markdown).toContain("# 一级标题示例");
    expect(markdown.indexOf("**2.2.3 文内标题")).toBeLessThan(markdown.indexOf("**2.2.3.1 Header 1**"));
  });

  it("高亮 / callout / 表格各自给出对应示例", () => {
    const cases: Array<[string, string, string]> = [
      ["1.2.5 高亮", "highlight-color", "==高亮内容=="],
      ["1.2.6 提示框", "callout-bg", "[!tip]"],
      ["1.2.7 表格", "table-border", "| 列一 | 列二 |"],
    ];
    for (const [title, id, expected] of cases) {
      const sections = sectionsWith([[1, title]], [id]);
      const markdown = buildPreviewMarkdown(sections);
      expect(markdown, title).toContain(`**${title}**`);
      expect(markdown, title).toContain(expected);
    }
  });

  it("分组小标题也按多语言标题取自 heading", () => {
    const sections = sectionsWith([[1, "1.2.3 命令面板背景"]], ["content-note"]);
    const groups = groupSettingsByScope(sections).content;
    expect(groups).toHaveLength(1);
    expect(sampleForGroup(groups[0])).toContain("这是一段普通正文示例");
  });
});
