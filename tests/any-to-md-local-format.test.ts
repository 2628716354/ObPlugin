import { describe, expect, it } from "vitest";
import { formatLocally } from "../src/features/any-to-md/local-format";

/** 照着网页打印版 PDF 的实际转换结果裁的一段 */
const PDF_LIKE = [
  "2026/12/12 16:16",
  "",
  "从零实现高性能无限画布",
  "",
  "一、渲染技术选型：DOM、Canvas 2D 还是 WebGL？",
  "",
  "在现代 Web 前端工程中， 无限画布（Infinite Canvas） 已经",
  "",
  "成为白板协作（Excalidraw、Miro、tldraw）的核心交互底座。",
  "",
  "1 / 14",
  "",
  "代码解读复制代码function resizeCanvas(canvas: HTMLCanvasElement): number {",
  "",
  "const dpr = window.devicePixelRatio || 1;",
  "",
  "canvas.width = canvas.clientWidth * dpr;",
  "",
  "return dpr;",
  "",
  "}",
  "",
  "这样就能保证高分屏下绘制不模糊。",
].join("\n");

describe("本地确定性排版", () => {
  it("删页码与时间戳、升标题、合并硬换行、代码补围栏", () => {
    const { markdown, changes } = formatLocally(PDF_LIKE);

    expect(changes).toBeGreaterThan(0);
    // 噪音清干净
    expect(markdown).not.toContain("1 / 14");
    expect(markdown).not.toContain("2026/12/12");
    expect(markdown).not.toContain("复制代码");

    // 纯文本标题升成 ##
    expect(markdown).toContain("## 一、渲染技术选型：DOM、Canvas 2D 还是 WebGL？");

    // 被拆成两行的段落合回一段
    expect(markdown).toContain(
      "在现代 Web 前端工程中， 无限画布（Infinite Canvas） 已经成为白板协作（Excalidraw、Miro、tldraw）的核心交互底座。",
    );

    // 代码进围栏且语言猜成 ts
    expect(markdown).toContain("```ts\nfunction resizeCanvas");
    expect(markdown).toContain("return dpr;");
    expect(markdown).toContain("```");

    // 代码块后面的正文没被吞进代码块
    expect(markdown).toContain("这样就能保证高分屏下绘制不模糊。");
  });

  it("`（一）` 与 `1.1` 升成 ###", () => {
    const { markdown } = formatLocally("（一）坐标系\n\n1.1 坐标换算\n\n正文结束。");
    expect(markdown).toContain("### （一）坐标系");
    expect(markdown).toContain("### 1.1 坐标换算");
  });

  it("已有的 ``` 围栏内容原样保留，不重复包裹", () => {
    const source = [
      "## 标题",
      "",
      "```ts",
      "const a = 1;",
      "```",
      "",
      "正文一段。",
    ].join("\n");
    const { markdown } = formatLocally(source);
    expect(markdown).toBe(source);
  });

  it("干净的稿子不改动", () => {
    const source = ["## 标题", "", "这是一段完整的正文，它以句号结尾。", "", "```ts", "const a = 1;", "```"].join(
      "\n",
    );
    const { markdown, changes } = formatLocally(source);
    expect(markdown).toBe(source);
    expect(changes).toBe(0);
  });

  it("英文在换行处补空格，中文直接相接", () => {
    const { markdown } = formatLocally("The quick brown\n\nfox jumps over\nthe lazy dog.");
    expect(markdown).toContain("The quick brown fox jumps over the lazy dog.");
  });

  it("空内容不炸", () => {
    expect(formatLocally("   \n\n ").markdown).toBe("");
  });
});
