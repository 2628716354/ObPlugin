import { describe, expect, it } from "vitest";
import { buildMergedHtml } from "../src/features/export/pdf/merge";
import { DEFAULT_PDF_SETTINGS } from "../src/features/export/pdf/options";

const settings = { ...DEFAULT_PDF_SETTINGS, pageSize: "A5" as const, margin: 12 };

describe("合并导出 PDF：文档组装", () => {
  it("每章包一层 section，章标题只在原文没有 h1 时补", () => {
    const html = buildMergedHtml(
      [
        { title: "第一篇", blocks: ["<h1>自带标题</h1>", "<p>正文一</p>"] },
        { title: "第二篇", blocks: ["<p>正文二</p>"] },
      ],
      "合集",
      settings,
    );

    expect(html.match(/class="pdf-chapter"/g)).toHaveLength(2);
    // 第一篇自己以 h1 开头，不再重复插入章标题
    expect(html).not.toContain(">第一篇</h1>");
    expect(html).toContain('<h1 class="pdf-chapter-title">第二篇</h1>');
  });

  it("章标题做 HTML 转义", () => {
    const html = buildMergedHtml([{ title: "A & B <C>", blocks: ["<p>x</p>"] }], "合集", settings);

    expect(html).toContain("A &amp; B &lt;C&gt;");
    expect(html).not.toContain("<C>");
  });

  it("空章有占位文本，不产出空 section", () => {
    const html = buildMergedHtml([{ title: "空章", blocks: [] }], "合集", settings);

    expect(html).toContain("（空笔记）");
  });

  it("复用单篇导出的 @page 与打印样式，含分页规则", () => {
    const html = buildMergedHtml([{ title: "甲", blocks: ["<p>x</p>"] }], "合集", settings);

    expect(html).toContain("@page { size: A5; margin: 12mm; }");
    expect(html).toContain(".pdf-chapter + .pdf-chapter");
    expect(html).toContain("<title>合集</title>");
    expect(html.startsWith("<!doctype html>")).toBe(true);
  });
});
