import { describe, expect, it } from "vitest";
import {
  collectTags,
  listAllTags,
  normalizeTag,
  normalizeTags,
  parseFrontmatterTags,
  removeTag,
  renameTag,
  renderTagIndex,
  renderTagReport,
  setTags,
  splitFrontmatter,
} from "../src/features/wiki/logic/tags";

describe("标签规范化", () => {
  it("统一小写、去 #、空格转 -、允许层级", () => {
    expect(normalizeTag("#AI")).toBe("ai");
    expect(normalizeTag("机器学习 基础")).toBe("机器学习-基础");
    expect(normalizeTag("主题 / 子主题")).toBe("主题/子主题");
    expect(normalizeTag("a//b")).toBe("a/b");
    expect(normalizeTag("  #Foo-Bar  ")).toBe("foo-bar");
  });

  it("拒绝空值与越界路径段", () => {
    expect(normalizeTag("")).toBe("");
    expect(normalizeTag("   ")).toBe("");
    expect(normalizeTag("..")).toBe("");
    expect(normalizeTag("../x")).toBe("");
    expect(normalizeTag("a/../b")).toBe("");
  });

  it("批量去重、限制数量，max<=0 返回空", () => {
    expect(normalizeTags(["AI", "ai", " ML ", ""])).toEqual(["ai", "ml"]);
    expect(normalizeTags(["a", "b", "c"], 2)).toEqual(["a", "b"]);
    expect(normalizeTags("a, b c", 3)).toEqual(["a", "b", "c"]);
    expect(normalizeTags(["a"], 0)).toEqual([]);
    expect(normalizeTags("broken" as unknown, -1)).toEqual([]);
  });
});

describe("frontmatter 标签", () => {
  it("拆分 frontmatter 与正文", () => {
    const { frontmatter, body } = splitFrontmatter("---\ntitle: A\n---\n# A\n");
    expect(frontmatter).toBe("title: A");
    expect(body).toBe("# A\n");

    const plain = splitFrontmatter("# 没有 frontmatter");
    expect(plain.frontmatter).toBeNull();
    expect(plain.body).toBe("# 没有 frontmatter");
  });

  it("解析内联数组与逗号分隔写法", () => {
    const inline = parseFrontmatterTags("---\ntags: [AI, 机器学习]\n---\n# A");
    expect(inline.tags).toEqual(["ai", "机器学习"]);
    expect(inline.body).toBe("# A");
    expect(inline.hasFrontmatter).toBe(true);

    const comma = parseFrontmatterTags("---\ntags: ai, ml\n---\n正文");
    expect(comma.tags).toEqual(["ai", "ml"]);
  });

  it("解析 YAML 块列表", () => {
    const parsed = parseFrontmatterTags("---\ntags:\n  - AI\n  - 主题/子主题\n---\n# A");
    expect(parsed.tags).toEqual(["ai", "主题/子主题"]);
    expect(parsed.invalid).toEqual([]);
  });

  it("报告非法写法与重复标签", () => {
    const parsed = parseFrontmatterTags(
      '---\ntags: [AI, ai, "机器学习 基础", bad#tag]\n---\n# A',
    );
    expect(parsed.tags).toEqual(["ai"]);
    expect(parsed.duplicates).toEqual(["ai"]);
    expect(parsed.invalid.map((item) => item.raw)).toEqual(["机器学习 基础", "bad#tag"]);
  });

  it("写入时保留其他键，替换旧 tags", () => {
    const content = "---\ntitle: A\ntags:\n  - old\n---\n# A";
    const next = setTags(content, ["AI", "ml"]);
    expect(next).toBe("---\ntitle: A\ntags: [ai, ml]\n---\n# A");
  });

  it("无 frontmatter 时新建，清空时移除整块", () => {
    expect(setTags("# A", ["ai"])).toBe("---\ntags: [ai]\n---\n# A");
    expect(setTags("# A", [])).toBe("# A");
    expect(setTags("---\ntags: [ai]\n---\n# A", [])).toBe("# A");
  });

  it("重命名与删除标签，未知标签原样返回", () => {
    const content = "---\ntags: [ai, ml]\n---\n# A";
    expect(renameTag(content, "AI", "机器学习")).toBe(
      "---\ntags: [机器学习, ml]\n---\n# A",
    );
    expect(removeTag(content, "ml")).toBe("---\ntags: [ai]\n---\n# A");
    expect(renameTag(content, "missing", "x")).toBe(content);
    expect(removeTag(content, "missing")).toBe(content);
  });
});

describe("标签索引", () => {
  const pages = [
    { path: "AWiki/wiki/a.md", title: "A", tags: ["ai", "ml"] },
    { path: "AWiki/wiki/b.md", title: "B", tags: ["AI"] },
    { path: "AWiki/wiki/c.md", title: "C", tags: [] },
  ];

  it("按标签分组并单独列出未打标签页面", () => {
    const collected = collectTags(pages);
    expect(collected.groups.map((group) => group.tag)).toEqual(["ai", "ml"]);
    expect(collected.groups[0].pages.map((page) => page.title)).toEqual(["A", "B"]);
    expect(collected.untagged.map((page) => page.title)).toEqual(["C"]);
    expect(listAllTags(pages)).toEqual(["ai", "ml"]);
  });

  it("生成 tags.md 索引", () => {
    const content = renderTagIndex(pages, 0);
    expect(content).toContain("## ai（2）");
    expect(content).toContain("- [[AWiki/wiki/a|A]]");
    expect(content).toContain("## 未打标签（1）");
    expect(content).toContain("- [[AWiki/wiki/c|C]]");
  });

  it("生成 /tag list 统计报告", () => {
    const report = renderTagReport(pages);
    expect(report).toContain("2 个标签");
    expect(report).toContain("- ai：2 个页面");
    expect(report).toContain("未打标签 1 个");
    expect(renderTagReport([])).toContain("/init");
  });
});
