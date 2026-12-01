import { describe, expect, it } from "vitest";
import { packDocx } from "./pack-docx";

describe("DOCX 行内与 HTML 处理", () => {
  it("==高亮== 写成 Word 黄色底纹，标记本身不出现", async () => {
    const { document } = await packDocx("前==重点==后");
    expect(document).toContain('<w:highlight w:val="yellow"/>');
    expect(document).toContain("重点");
    expect(document).not.toContain("==");
  });

  it("块级 HTML 的可见文字进入文档，标签被剥离", async () => {
    const { document } = await packDocx("<div>块级内容</div>\n\n正文");
    expect(document).toContain("块级内容");
    expect(document).toContain("正文");
    expect(document).not.toContain("<div>");
  });

  it("Obsidian 注释 %%…%% 不进入文档", async () => {
    const { document } = await packDocx("可见%%不该出现%%可见");
    expect(document).toContain("可见可见");
    expect(document).not.toContain("不该出现");
  });
});
