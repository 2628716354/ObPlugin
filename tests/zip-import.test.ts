import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  encodeMarkdownLinkPath,
  isZipName,
  planZipImport,
  resolveAttachmentFolder,
  zipPathFromClipboardText,
  type ZipEntry,
} from "../src/features/zip-import/core";
import { isSafeArchiveEntry } from "../src/core/paths";

const encoder = new TextEncoder();
const entry = (name: string, content: string): ZipEntry => ({
  name,
  data: encoder.encode(content),
});

describe("压缩包导入 · 附件目录与路径安全", () => {
  it("归一 Obsidian 的附件文件夹设置", () => {
    expect(resolveAttachmentFolder("附件/图片")).toBe("附件/图片");
    expect(resolveAttachmentFolder("/附件/图片/")).toBe("附件/图片");
    expect(resolveAttachmentFolder("./")).toBe("");
    expect(resolveAttachmentFolder("/")).toBe("");
    expect(resolveAttachmentFolder("")).toBe("");
    expect(resolveAttachmentFolder("附件/../越界")).toBe("");
  });

  it("Markdown 链接只转义破坏语法的字符，保留中文", () => {
    expect(encodeMarkdownLinkPath("附件/图片/fig 1-1.png")).toBe("附件/图片/fig%201-1.png");
    expect(encodeMarkdownLinkPath("附件/图(1)#2.png")).toBe("附件/图%281%29%232.png");
  });

  it("压缩包路径安全检查仍然拦住 Zip Slip", () => {
    expect(isSafeArchiveEntry("LIN2.1协议_完整版.assets/fig_1-1.png")).toBe(true);
    expect(isSafeArchiveEntry("../../evil.md")).toBe(false);
    expect(isSafeArchiveEntry("..\\evil.md")).toBe(false);
    expect(isSafeArchiveEntry("C:/Windows/system.ini")).toBe(false);
  });
});

describe("压缩包导入 · 规划与链接重写", () => {
  it("md 放根目录、附件放指定附件目录，并重写图片链接", () => {
    const md = [
      "---",
      "title: LIN 入门",
      "---",
      "",
      "# LIN 入门",
      "",
      "![图1.1 LIN 在汽车中的应用](LIN2.1协议_完整版.assets/fig_1-1.png)",
      "![图1.2](LIN2.1协议_完整版.assets/fig%202-2.png)",
      "![[LIN2.1协议_完整版.assets/fig_3-1.png|图3.1]]",
      "",
      "```md",
      "![不改代码](LIN2.1协议_完整版.assets/fig_1-1.png)",
      "```",
      "行内代码 `![也不改](LIN2.1协议_完整版.assets/fig_1-1.png)`",
      "",
      "![外部图](https://example.com/a.png)",
    ].join("\n");
    const entries: ZipEntry[] = [
      entry("LIN2.1协议_完整版.assets/fig_1-1.png", "png1"),
      entry("LIN2.1协议_完整版.assets/fig 2-2.png", "png2"),
      entry("LIN2.1协议_完整版.assets/fig_3-1.png", "png3"),
      entry("LIN2.1协议_完整版.md", md),
      entry("__MACOSX/._ignored", "junk"),
      entry("LIN2.1协议_完整版.assets/.DS_Store", "junk"),
      entry("docs/nested/", ""),
    ];

    const plan = planZipImport(entries, { attachmentFolder: "附件/图片" });
    expect(plan.markdown).toHaveLength(1);
    expect(plan.markdown[0].path).toBe("LIN2.1协议_完整版.md");
    expect(plan.markdown[0].content).toContain(
      "![图1.1 LIN 在汽车中的应用](附件/图片/fig_1-1.png)",
    );
    expect(plan.markdown[0].content).toContain("![图1.2](附件/图片/fig%202-2.png)");
    expect(plan.markdown[0].content).toContain("![[附件/图片/fig_3-1.png|图3.1]]");
    expect(plan.markdown[0].content).toContain(
      "![不改代码](LIN2.1协议_完整版.assets/fig_1-1.png)",
    );
    expect(plan.markdown[0].content).toContain(
      "![也不改](LIN2.1协议_完整版.assets/fig_1-1.png)",
    );
    expect(plan.markdown[0].content).toContain("![外部图](https://example.com/a.png)");
    expect(plan.attachments.map((item) => item.path)).toEqual([
      "附件/图片/fig 2-2.png",
      "附件/图片/fig_1-1.png",
      "附件/图片/fig_3-1.png",
    ]);
    expect(plan.skipped).toHaveLength(3);
    expect(plan.unresolvedLinks).toEqual([]);
  });

  it("目标已存在时自动加 (1)，并把图片链接指向改名后的附件", () => {
    const entries: ZipEntry[] = [
      entry("assets/fig.png", "png"),
      entry("notes/A.md", "# A\n![图](assets/fig.png)"),
    ];
    const existing = new Set(["A.md", "附件/图片/fig.png"]);
    const plan = planZipImport(entries, {
      attachmentFolder: "附件/图片",
      exists: (path) => existing.has(path),
    });
    expect(plan.markdown[0].path).toBe("A (1).md");
    expect(plan.attachments[0].path).toBe("附件/图片/fig (1).png");
    expect(plan.markdown[0].content).toBe("# A\n![图](附件/图片/fig%20%281%29.png)");
  });

  it("附件目录指向 Vault 根时同样可用；不安全的条目直接抛错", () => {
    const entries: ZipEntry[] = [entry("assets/a.png", "png"), entry("A.md", "![a](assets/a.png)")];
    const plan = planZipImport(entries, { attachmentFolder: "./" });
    expect(plan.attachments[0].path).toBe("a.png");
    expect(plan.markdown[0].content).toBe("![a](a.png)");

    expect(() =>
      planZipImport([entry("../outside.md", "# evil")], { attachmentFolder: "附件" }),
    ).toThrow(/不安全的路径/);
    expect(() =>
      planZipImport([entry("..\\..\\outside.md", "# evil")], { attachmentFolder: "附件" }),
    ).toThrow(/不安全的路径/);
  });

  it("兼容 Windows 工具打包的反斜杠条目名", () => {
    const plan = planZipImport(
      [
        entry("LIN2.1协议_完整版.assets\\fig_1-1.png", "png"),
        entry("LIN2.1协议_完整版.md", "# LIN\n\n![图1.1](LIN2.1协议_完整版.assets/fig_1-1.png)"),
      ],
      { attachmentFolder: "附件/图片" },
    );
    expect(plan.attachments[0].path).toBe("附件/图片/fig_1-1.png");
    expect(plan.markdown[0].content).toBe("# LIN\n\n![图1.1](附件/图片/fig_1-1.png)");
    expect(plan.unresolvedLinks).toEqual([]);
  });

  it("记录找不到附件的本地图片链接，保持原文不丢", () => {
    const plan = planZipImport([entry("A.md", "![缺图](assets/missing.png)")], {
      attachmentFolder: "附件",
    });
    expect(plan.attachments).toEqual([]);
    expect(plan.markdown[0].content).toBe("![缺图](assets/missing.png)");
    expect(plan.unresolvedLinks).toEqual([
      { mdPath: "A.md", link: "![缺图](assets/missing.png)" },
    ]);
  });

  it("不同子目录的同名附件各自避让，链接分别指向对应文件", () => {
    const plan = planZipImport(
      [
        entry("a/fig.png", "png-a"),
        entry("b/fig.png", "png-b"),
        entry("A.md", "![一](a/fig.png)\n![二](b/fig.png)"),
      ],
      { attachmentFolder: "附件/图片" },
    );
    expect(plan.attachments.map((item) => item.path)).toEqual([
      "附件/图片/fig.png",
      "附件/图片/fig (1).png",
    ]);
    expect(plan.markdown[0].content).toBe(
      "![一](附件/图片/fig.png)\n![二](附件/图片/fig%20%281%29.png)",
    );
  });

  it("压缩包目录名或文件名含空格时仍能匹配并重写图片链接", () => {
    const md = [
      "![原书封面](Effective Java中文版_完整版.assets/page_001.jpg)",
      '![带标题](Effective Java中文版_完整版.assets/page_002.jpg "封面")',
      "![尖括号](<Effective Java中文版_完整版.assets/page_003.jpg>)",
      "![成对括号](Effective Java中文版_完整版.assets/table(2).jpg)",
      "![外部](<https://example.com/a b.png>)",
    ].join("\n");
    const plan = planZipImport(
      [
        entry("Effective Java中文版_完整版.assets/page_001.jpg", "jpg1"),
        entry("Effective Java中文版_完整版.assets/page_002.jpg", "jpg2"),
        entry("Effective Java中文版_完整版.assets/page_003.jpg", "jpg3"),
        entry("Effective Java中文版_完整版.assets/table(2).jpg", "jpg4"),
        entry("Effective Java中文版_完整版.md", md),
      ],
      { attachmentFolder: "附件" },
    );
    expect(plan.markdown[0].content).toBe(
      [
        "![原书封面](附件/page_001.jpg)",
        '![带标题](附件/page_002.jpg "封面")',
        "![尖括号](附件/page_003.jpg)",
        "![成对括号](附件/table%282%29.jpg)",
        "![外部](<https://example.com/a b.png>)",
      ].join("\n"),
    );
    expect(plan.unresolvedLinks).toEqual([]);
  });

  it("正文中的泛型尖括号转义成实体，不影响代码块、frontmatter 与真实成对 HTML", () => {
    const md = [
      "---",
      "title: List<Object> 与泛型",
      "---",
      "",
      "如List<Object>，以及List<String>、(<E extends Delayed>)与Stack<List<String>>。",
      "注意，可以声明NutritionFacts.Builder类来实现Builder<NutritionFacts>。",
      "复杂声明 (<T extends Enum<T> & Operation> Class<T>) 与普通比较 a < b。",
      "Javadoc示例: <p>This method is <i>not</i> guaranteed to run in constant time.",
      "未闭合的 <code>标签和HTML标签 (<p>和<i>)。",
      "自动链接 <https://example.com/a?x=1&y=2> 与 ![缺图](<missing file.png>)",
      "",
      "```java",
      "List<String> strings = new ArrayList<String>();",
      "if (a < b && c > d) {}",
      "```",
      "行内代码 `List<Object>` 保持原样",
    ].join("\n");
    const plan = planZipImport([entry("A.md", md)], { attachmentFolder: "附件" });
    const content = plan.markdown[0].content;
    expect(content).toContain("title: List<Object> 与泛型");
    expect(content).toContain(
      "如List&lt;Object>，以及List&lt;String>、(&lt;E extends Delayed>)与Stack&lt;List&lt;String>>。",
    );
    expect(content).toContain(
      "注意，可以声明NutritionFacts.Builder类来实现Builder&lt;NutritionFacts>。",
    );
    expect(content).toContain(
      "复杂声明 (&lt;T extends Enum&lt;T> & Operation> Class&lt;T>) 与普通比较 a &lt; b。",
    );
    expect(content).toContain(
      "Javadoc示例: &lt;p>This method is <i>not</i> guaranteed to run in constant time.",
    );
    expect(content).toContain("未闭合的 &lt;code>标签和HTML标签 (&lt;p>和&lt;i>)。");
    expect(content).toContain("自动链接 <https://example.com/a?x=1&y=2> 与 ![缺图](<missing file.png>)");
    expect(content).toContain("List<String> strings = new ArrayList<String>();");
    expect(content).toContain("if (a < b && c > d) {}");
    expect(content).toContain("行内代码 `List<Object>` 保持原样");
  });

  it("与 fflate 解压结果直接对接", () => {
    const zipped = zipSync({
      "LIN.assets/fig_1-1.png": strToU8("png"),
      "LIN.md": strToU8("# LIN\n\n![图1.1](LIN.assets/fig_1-1.png)"),
    });
    const entries = Object.entries(unzipSync(zipped)).map(([name, data]) => ({ name, data }));
    const plan = planZipImport(entries, { attachmentFolder: "附件/图片" });
    expect(plan.markdown[0].path).toBe("LIN.md");
    expect(plan.markdown[0].content).toBe("# LIN\n\n![图1.1](附件/图片/fig_1-1.png)");
  });
});

describe("压缩包导入 · 粘贴路径解析", () => {
  it("只识别 .zip 文件（大小写不敏感）", () => {
    expect(isZipName("a.zip")).toBe(true);
    expect(isZipName("A.ZIP")).toBe(true);
    expect(isZipName("a.md")).toBe(false);
    expect(isZipName("a.zip.txt")).toBe(false);
  });

  it("解析 Windows 盘符路径、带引号路径与 file:// URL", () => {
    expect(zipPathFromClipboardText(`"D:\\ books\\LIN.zip"`)).toBe(`D:\\ books\\LIN.zip`);
    expect(zipPathFromClipboardText("D:/work/LIN2.1协议_完整版_含图打包.zip")).toBe(
      "D:/work/LIN2.1协议_完整版_含图打包.zip",
    );
    expect(zipPathFromClipboardText("file:///C:/Users/godzs/Downloads/book.zip")).toBe(
      "C:/Users/godzs/Downloads/book.zip",
    );
    expect(zipPathFromClipboardText("file:///D:/work/%E5%8D%8F%E8%AE%AE.zip")).toBe(
      "D:/work/协议.zip",
    );
  });

  it("非 .zip 文本与空剪贴板返回 null", () => {
    expect(zipPathFromClipboardText("")).toBeNull();
    expect(zipPathFromClipboardText("https://example.com/a.zip")).toBeNull();
    expect(zipPathFromClipboardText("D:/work/readme.md")).toBeNull();
    expect(zipPathFromClipboardText("一段普通文字")).toBeNull();
  });
});
