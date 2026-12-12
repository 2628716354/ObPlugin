import { describe, expect, it } from "vitest";
import { inspectMarkdown, issueLines, issueSummary } from "../src/features/any-to-md/quality";

/** 照着网页打印版 PDF 的实际转换结果裁的一小段 */
const MESSY = [
  "2026/12/12 16:16",
  "",
  "从零实现高性能无限画布：坐标系、渲染与性能优化实战",
  "",
  "在现代 Web 前端工程中， 无限画布（Infinite Canvas） 已经",
  "",
  "成为白板协作（Excalidraw、Miro、tldraw）的核心交互底座。",
  "",
  "一、渲染技术选型：DOM、Canvas 2D 还是 WebGL？",
  "",
  "1 / 14",
  "",
  "代码解读复制代码function resizeCanvas(canvas: HTMLCanvasElement): number {",
  "",
  "const dpr = window.devicePixelRatio || 1;",
].join("\n");

describe("修复结果的本地结构校验", () => {
  it("拍平的代码、页码、复制按钮、纯文本标题都能认出来", () => {
    const ids = inspectMarkdown(MESSY).map((issue) => issue.id);
    expect(ids).toContain("unfenced-code");
    expect(ids).toContain("page-noise");
    expect(ids).toContain("copy-button");
    expect(ids).toContain("plain-heading");
  });

  it("每行一段的正文判为硬换行", () => {
    const wrapped = Array.from(
      { length: 8 },
      (_, index) => `这是第 ${index} 行没有句末标点的正文`,
    ).join("\n\n");
    expect(inspectMarkdown(wrapped).map((issue) => issue.id)).toContain("wrapped-lines");
  });

  it("规范的稿子不报任何问题", () => {
    const clean = [
      "## 渲染技术选型",
      "",
      "在现代 Web 前端工程中，无限画布已经成为白板协作、设计工具与节点编排的核心交互底座，下面从底层模型开始拆解。",
      "",
      "```ts",
      "const dpr = window.devicePixelRatio || 1;",
      "```",
    ].join("\n");
    expect(inspectMarkdown(clean)).toEqual([]);
  });

  it("围栏数量为奇数（分段切在半截代码上）时不误报代码与硬换行", () => {
    const half = ["const dpr = window.devicePixelRatio || 1;", "```"].join("\n");
    expect(inspectMarkdown(half)).toEqual([]);
  });

  it("有 # 标题时不再因为「一、」报纯文本标题", () => {
    const text = ["## 一、渲染技术选型", "", "正文内容足够长，用来占位。"].join("\n");
    expect(inspectMarkdown(text).map((issue) => issue.id)).not.toContain("plain-heading");
  });

  it("空内容不报问题", () => {
    expect(inspectMarkdown("   ")).toEqual([]);
  });

  it("问题清单能直接拼进重试提示词，汇总最多三条", () => {
    const issues = inspectMarkdown(MESSY);
    expect(issueLines(issues).length).toBe(issues.length);
    expect(issueSummary(issues)).not.toContain("\n");

    const many = [...issues, ...issues, ...issues];
    expect(issueSummary(many).split("；")).toHaveLength(3);
  });
});
