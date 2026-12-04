import { describe, expect, it } from "vitest";
import {
  hasParentSegment,
  isUnder,
  isWikiPage,
  joinVaultPath,
  normalizeVaultPath,
  normalizeWikiPagePath,
  slugifyTitle,
  titleFromPath,
  wikiDir,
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
    expect(slugifyTitle("   ")).toBe("untitled");
  });
});
