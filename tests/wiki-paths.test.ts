import { describe, expect, it } from "vitest";
import {
  fixLegacySharpLinkTarget,
  hasParentSegment,
  hasUnsafeWikiPathChars,
  isUnder,
  isWikiPage,
  joinVaultPath,
  linkLookupKeys,
  normalizeVaultPath,
  normalizeWikiPagePath,
  rewriteLegacySharpLinks,
  rewriteWikiLinks,
  sanitizeWikiPagePath,
  sanitizeWikiPathSegment,
  selectMovesBack,
  slugifyTitle,
  titleFromPath,
  wikiDir,
  wikiRenameLinkPairs,
} from "../src/features/wiki/logic/paths";

describe("Wiki 路径", () => {
  it("统一分隔符并折叠空段", () => {
    expect(normalizeVaultPath("\\LLM Wiki\\\\wiki\\a.md")).toBe("LLM Wiki/wiki/a.md");
    expect(joinVaultPath("LLM Wiki", "wiki", "/a.md")).toBe("LLM Wiki/wiki/a.md");
  });

  it("判断归属", () => {
    expect(isUnder("LLM Wiki", "LLM Wiki/wiki/a.md")).toBe(true);
    expect(isUnder("LLM Wiki", "LLM Wiki2/wiki/a.md")).toBe(false);
    expect(isUnder("", "any/path.md")).toBe(true);
    // 字符串前缀判断挡不住 ..：normalizeVaultPath 会保留它
    expect(isUnder("AWiki/wiki", "AWiki/wiki/../../vault.md")).toBe(false);
    expect(isUnder("AWiki/wiki", "AWiki\\wiki\\..\\..\\vault.md")).toBe(false);
  });

  it("检测越界段", () => {
    expect(hasParentSegment("../a.md")).toBe(true);
    expect(hasParentSegment("a/../b.md")).toBe(true);
    expect(hasParentSegment("a/b.md")).toBe(false);
  });

  it("规整页面路径", () => {
    expect(normalizeWikiPagePath("LLM Wiki", "主题/页")).toBe("LLM Wiki/wiki/主题/页.md");
    expect(normalizeWikiPagePath("LLM Wiki", "wiki/主题/页.md")).toBe(
      "LLM Wiki/wiki/主题/页.md",
    );
    expect(normalizeWikiPagePath("LLM Wiki", "LLM Wiki/wiki/页.md")).toBe(
      "LLM Wiki/wiki/页.md",
    );
    expect(normalizeWikiPagePath("LLM Wiki", "../越界.md")).toBeNull();
    expect(normalizeWikiPagePath("LLM Wiki", "  ")).toBeNull();
    // 根目录为空表示 Vault 根目录，页面落在 wiki/ 下
    expect(normalizeWikiPagePath("", "主题/页")).toBe("wiki/主题/页.md");
  });

  it("页面归属校验", () => {
    expect(isWikiPage("LLM Wiki", "LLM Wiki/wiki/a.md")).toBe(true);
    expect(isWikiPage("LLM Wiki", "LLM Wiki/raw/a.md")).toBe(false);
    expect(isWikiPage("LLM Wiki", "LLM Wiki/wiki/a.txt")).toBe(false);
  });

  it("目录与标题", () => {
    expect(wikiDir("LLM Wiki", "wiki")).toBe("LLM Wiki/wiki");
    expect(wikiDir("", "wiki")).toBe("wiki");
    expect(titleFromPath("LLM Wiki/wiki/主题/页.md")).toBe("页");
    expect(slugifyTitle("Hello World: 你好/世界")).toBe("Hello-World-你好-世界");
    expect(slugifyTitle("C# 图像处理")).toBe("CSharp-图像处理");
    expect(slugifyTitle("   ")).toBe("untitled");
  });

  it("清洗文件名里的 Obsidian 链接特殊字符：# 转 Sharp，其余非法字符转 -", () => {
    expect(sanitizeWikiPathSegment("C#工业视觉学习路线.md")).toBe(
      "CSharp工业视觉学习路线.md",
    );
    expect(sanitizeWikiPathSegment("a|b^c[d].md")).toBe("a-b-c-d-.md");
    expect(sanitizeWikiPathSegment("  ")).toBe("untitled");
    expect(hasUnsafeWikiPathChars("C#.md")).toBe(true);
    expect(hasUnsafeWikiPathChars("CSharp.md")).toBe(false);
    expect(normalizeWikiPagePath("LLM Wiki", "开发工具/C#工业视觉学习路线.md")).toBe(
      "LLM Wiki/wiki/开发工具/CSharp工业视觉学习路线.md",
    );
    expect(sanitizeWikiPagePath("LLM Wiki", "LLM Wiki/wiki/开发工具/C#.md")).toBe(
      "LLM Wiki/wiki/开发工具/CSharp.md",
    );
    expect(sanitizeWikiPagePath("LLM Wiki", "LLM Wiki/raw/C#.md")).toBeNull();
  });

  it("改名后改写 wikilink 目标但保留别名与标题锚点", () => {
    const root = "LLM Wiki";
    const pairs = wikiRenameLinkPairs(
      root,
      "LLM Wiki/wiki/开发工具/C#工业视觉学习路线.md",
      "LLM Wiki/wiki/开发工具/CSharp工业视觉学习路线.md",
    );
    const content = [
      "见 [[LLM Wiki/wiki/开发工具/C#工业视觉学习路线|C#工业视觉学习路线]]",
      "与 [[开发工具/C#工业视觉学习路线#小节]]、[[C#工业视觉学习路线.md]]",
      "普通文字 C#工业视觉学习路线 不改",
    ].join("\n");
    const next = rewriteWikiLinks(content, pairs);
    expect(next).toContain(
      "[[LLM Wiki/wiki/开发工具/CSharp工业视觉学习路线|C#工业视觉学习路线]]",
    );
    expect(next).toContain("[[开发工具/CSharp工业视觉学习路线#小节]]");
    expect(next).toContain("[[CSharp工业视觉学习路线.md]]");
    expect(next).toContain("普通文字 C#工业视觉学习路线 不改");
  });

  it("历史遗留的 # 文件名链接：目标页存在时改 Sharp，正常标题锚点不动", () => {
    const pages = [
      "wiki/开发工具/CSharp工业视觉学习路线.md",
      "wiki/开发工具/OpenCvSharp4图像处理基础.md",
      "wiki/开发工具/CSharp笔记.md",
    ];
    const lookup = new Set(pages.flatMap((path) => linkLookupKeys(path)));
    expect(
      fixLegacySharpLinkTarget("wiki/开发工具/C#工业视觉学习路线", lookup),
    ).toBe("wiki/开发工具/CSharp工业视觉学习路线");
    expect(fixLegacySharpLinkTarget("C#工业视觉学习路线", lookup)).toBe(
      "CSharp工业视觉学习路线",
    );
    // 文件名含 # 且末尾还有标题锚点
    expect(fixLegacySharpLinkTarget("C#笔记#小节", lookup)).toBe("CSharp笔记#小节");
    // 正常标题锚点：换成 Sharp 后不命中任何页面，返回 null 保持原样
    expect(fixLegacySharpLinkTarget("OpenCvSharp4图像处理基础#环境", lookup)).toBeNull();
    expect(fixLegacySharpLinkTarget("wiki/开发工具/不存在#小节", lookup)).toBeNull();

    const content = [
      "见 [[wiki/开发工具/C#工业视觉学习路线|C# 工业视觉学习路线]]",
      "锚点 [[OpenCvSharp4图像处理基础#环境]] 不改",
      "嵌入 ![[C#工业视觉学习路线]]",
    ].join("\n");
    const next = rewriteLegacySharpLinks(content, pages);
    expect(next).toContain(
      "[[wiki/开发工具/CSharp工业视觉学习路线|C# 工业视觉学习路线]]",
    );
    expect(next).toContain("[[OpenCvSharp4图像处理基础#环境]] 不改");
    expect(next).toContain("![[CSharp工业视觉学习路线]]");
    // 幂等
    expect(rewriteLegacySharpLinks(next, pages)).toBe(next);
  });
});

describe("回滚时搬回 raw", () => {
  const moves = [
    { from: "LLM Wiki/raw/甲.md", to: "LLM Wiki/legacy/2026-12/甲.md" },
    { from: "LLM Wiki/raw/乙.md", to: "LLM Wiki/legacy/2026-12/乙.md" },
    { from: "LLM Wiki/raw/丙.md", to: "LLM Wiki/legacy/2026-12/丙.md" },
  ];

  it("只搬 legacy 还在、raw 已空的那篇", () => {
    const picked = selectMovesBack(moves, [
      // 甲：正常归档，应搬回
      "LLM Wiki/legacy/2026-12/甲.md",
      // 乙：用户回滚前又放了一份到 raw，不能覆盖
      "LLM Wiki/legacy/2026-12/乙.md",
      "LLM Wiki/raw/乙.md",
      // 丙：legacy 那份已被删掉，没什么可搬
      "LLM Wiki/raw/丙.md",
    ]);
    expect(picked).toEqual([moves[0]]);
  });

  it("没有移动记录时是空数组", () => {
    expect(selectMovesBack([], ["任意.md"])).toEqual([]);
  });
});
