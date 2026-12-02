import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../src/features/export/markdown/parse";
import { renderHtml } from "../src/features/export/pdf/render";
import type { ImageResolver } from "../src/features/export/images/resolve";

const missingResolver = {
  resolve: async () => ({ error: "测试环境无图片" }),
} as unknown as ImageResolver;

describe("PDF 渲染后端", () => {
  it("标题转义，内嵌 HTML 节点不进入输出", async () => {
    const { html } = await renderHtml(
      parseMarkdown("# A & B\n\n正文 <script>alert(1)</script>"),
      missingResolver,
      "标题 <x>",
    );

    expect(html).toContain("<title>标题 &lt;x&gt;</title>");
    expect(html).toContain("<h1>A &amp; B</h1>");
    // markdown 里的原始 HTML 节点应被丢弃，不能原样注入打印页面
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  it("任务列表用 ☑ / ☐ 渲染", async () => {
    const { html } = await renderHtml(parseMarkdown("- [x] 完成\n- [ ] 未完成"), missingResolver, "t");
    expect(html).toContain("☑");
    expect(html).toContain("☐");
  });

  it("缺失图片计入 missing 并显示占位样式", async () => {
    const { missing, html } = await renderHtml(parseMarkdown("![说明](nope.png)"), missingResolver, "t");
    expect(missing).toHaveLength(1);
    expect(missing[0].linkpath).toBe("nope.png");
    expect(html).toContain('class="pdf-missing"');
  });

  it("脚注定义渲染在文末", async () => {
    const { html } = await renderHtml(parseMarkdown("正文[^1]\n\n[^1]: 脚注正文"), missingResolver, "t");
    expect(html).toContain("脚注正文");
  });

  it("==高亮== 输出 mark 标签，标记本身不出现", async () => {
    const { html } = await renderHtml(parseMarkdown("前==重点==后"), missingResolver, "t");
    expect(html).toContain("<mark>重点</mark>");
    expect(html).not.toContain("==");
  });

  it("块级 HTML 保留可见文字，标签被剥离", async () => {
    const { html } = await renderHtml(parseMarkdown("<div>块级内容</div>"), missingResolver, "t");
    expect(html).toContain("块级内容");
    expect(html).not.toContain("<div>");
  });

  it("空笔记输出占位段落", async () => {
    const { html } = await renderHtml(parseMarkdown(""), missingResolver, "t");
    expect(html).toContain("（空笔记）");
  });
});
