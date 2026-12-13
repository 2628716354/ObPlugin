import { describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import { TFile } from "obsidian";
import { parseMarkdown } from "../src/features/export/markdown/parse";
import { renderEpubChapter } from "../src/features/export/epub/render";
import { buildEpubPackage, type EpubChapter } from "../src/features/export/epub/package";
import { extractLinkedNotes, removeNoteEmbeds } from "../src/features/export/epub/links";
import { buildEpub } from "../src/features/export/epub/build";
import type { ImageResolver } from "../src/features/export/images/resolve";

const pngBytes = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0x02, 0, 0, 0, 0x03, 0, 0, 0, 0, 0, 0, 0, 0,
]);

const imageResolver = {
  resolve: async (linkpath: string) =>
    linkpath.includes("nope")
      ? { error: "未找到" }
      : { image: { bytes: pngBytes, meta: { format: "png", width: 400, height: 200 } } },
} as unknown as ImageResolver;

describe("EPUB 章节渲染", () => {
  it("标题带锚点、图片转相对路径、缺失图片降级、任务列表与表格正常", async () => {
    const markdown = [
      "# 标题",
      "",
      "正文 **粗体** 与 ![[shot.png|300]]、![](nope.png)",
      "",
      "- [x] 完成",
      "",
      "| 报文 | 说明 |",
      "| --- | --- |",
      "| 0x10 | 上电 |",
    ].join("\n");

    const result = await renderEpubChapter(parseMarkdown(markdown), imageResolver, {
      chapterIndex: 1,
      idPrefix: "ch1",
    });

    expect(result.body).toContain('<h1 id="ch1-h1">标题</h1>');
    expect(result.body).toContain("<strong>粗体</strong>");
    expect(result.body).toContain('<img src="../images/img-1-1.png" width="300" alt="shot.png" />');
    expect(result.body).toContain('class="epub-missing"');
    expect(result.body).toContain("☑");
    expect(result.body).toContain("<th><strong>报文</strong></th>");

    expect(result.headings).toEqual([{ depth: 1, label: "标题", id: "ch1-h1" }]);
    expect(result.images).toHaveLength(1);
    expect(result.images[0].mediaType).toBe("image/png");
    expect(result.missing).toHaveLength(1);
  });

  it("WebP 属于 EPUB 不支持格式，按缺失提示而不是写入图片", async () => {
    const webpResolver = {
      resolve: async () => ({ image: { bytes: pngBytes, meta: { format: "webp", width: 10, height: 10 } } }),
    } as unknown as ImageResolver;

    const result = await renderEpubChapter(parseMarkdown("![[a.webp]]"), webpResolver, {
      chapterIndex: 1,
      idPrefix: "ch1",
    });

    expect(result.images).toHaveLength(0);
    expect(result.body).toContain("【图片缺失：a.webp】");
    expect(result.missing).toHaveLength(1);
  });
});

describe("EPUB 打包结构", () => {
  const chapters: EpubChapter[] = [
    {
      fileName: "text/chapter-1.xhtml",
      title: "第一章",
      body: "<h1 id=\"ch1-h1\">第一章</h1><h2 id=\"ch1-h2\">小节</h2><h3 id=\"ch1-h3\">细节</h3>",
      headings: [
        { depth: 1, label: "第一章", id: "ch1-h1" },
        { depth: 2, label: "小节", id: "ch1-h2" },
        { depth: 3, label: "细节", id: "ch1-h3" },
      ],
    },
    {
      fileName: "text/chapter-2.xhtml",
      title: "第二章",
      body: "<p>正文</p>",
      headings: [],
    },
  ];

  const bytes = buildEpubPackage({
    title: "测试书",
    language: "zh-CN",
    chapters,
    images: [{ fileName: "images/img-1-1.png", mediaType: "image/png", bytes: pngBytes }],
  });

  it("mimetype 是第一个条目且不压缩", () => {
    // ZIP 本地文件头：0x04034b50，压缩方法在偏移 8/9
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    const method = bytes[8] | (bytes[9] << 8);
    expect(method).toBe(0);
    const nameLength = bytes[26] | (bytes[27] << 8);
    const name = new TextDecoder().decode(bytes.slice(30, 30 + nameLength));
    expect(name).toBe("mimetype");
    expect(new TextDecoder().decode(bytes.slice(30 + nameLength, 30 + nameLength + 20))).toBe(
      "application/epub+zip",
    );
  });

  it("包含 container / opf / nav / ncx / 章节与图片", () => {
    const files = unzipSync(bytes);
    const names = Object.keys(files);
    for (const expected of [
      "META-INF/container.xml",
      "OEBPS/content.opf",
      "OEBPS/nav.xhtml",
      "OEBPS/toc.ncx",
      "OEBPS/style.css",
      "OEBPS/text/chapter-1.xhtml",
      "OEBPS/text/chapter-2.xhtml",
      "OEBPS/images/img-1-1.png",
    ]) {
      expect(names).toContain(expected);
    }

    const opf = new TextDecoder().decode(files["OEBPS/content.opf"]);
    expect(opf).toContain('version="3.0"');
    expect(opf).toContain('media-type="image/png"');
    // spine 顺序与章节一致
    expect(opf.indexOf('idref="ch1"')).toBeLessThan(opf.indexOf('idref="ch2"'));

    const chapter = new TextDecoder().decode(files["OEBPS/text/chapter-1.xhtml"]);
    expect(chapter).toContain('href="../style.css"');
    expect(chapter).toContain('<h1 id="ch1-h1">');

    const nav = new TextDecoder().decode(files["OEBPS/nav.xhtml"]);
    expect(nav).toContain('epub:type="toc"');
    expect(nav).toContain('href="text/chapter-1.xhtml#ch1-h3"');
    expect(nav).toContain("第二章");

    const ncx = new TextDecoder().decode(files["OEBPS/toc.ncx"]);
    expect(ncx).toContain("<navPoint");
    expect(ncx).toContain('src="text/chapter-1.xhtml#ch1-h2"');
    // 章节 + 3 个标题 + 第二章 = 5 个 navPoint
    expect(ncx.match(/<navPoint/g)).toHaveLength(5);
  });
});

/* ============================ 链接收集与递归 ============================ */

function makeFile(path: string): TFile {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const file = new TFile() as unknown as TFile;
  Object.assign(file, {
    name,
    path,
    basename: name.replace(/\.md$/, ""),
    extension: name.split(".").pop() ?? "",
  });
  return file;
}

function makeApp(
  contents: Record<string, string>,
  resolveMap: Record<string, string>,
  binaries: Record<string, Uint8Array> = {},
) {
  const files = Object.keys(contents).map(makeFile);
  const byPath = new Map(files.map((file) => [file.path, file]));

  const app = {
    metadataCache: {
      getFirstLinkpathDest: (linkpath: string) => {
        const path = resolveMap[linkpath];
        return path ? (byPath.get(path) ?? null) : null;
      },
    },
    vault: {
      cachedRead: async (file: TFile) => contents[file.path] ?? "",
      getFiles: () => files,
      getAbstractFileByPath: (path: string) => byPath.get(path) ?? null,
      readBinary: async (file: TFile) => {
        const bytes = binaries[file.path] ?? pngBytes;
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      },
    },
  };
  return { app, files, byPath };
}

describe("EPUB 子笔记收集", () => {
  it("按出现顺序提取 wiki 链接、嵌入与 markdown 链接，去重并忽略图片/外链", () => {
    const { app, byPath } = makeApp(
      { "A.md": "", "B.md": "", "C.md": "", "D.md": "" },
      { B: "B.md", C: "C.md", "D.md": "D.md" },
    );
    const markdown = "[[B]] 与 ![[C]]、[文字](D.md)、![](pic.png)、[外链](https://x.com)、[[B|别名]]";

    const linked = extractLinkedNotes(app as never, markdown, "A.md");
    expect(linked.map((item) => item.file.path)).toEqual(["B.md", "C.md", "D.md"]);
    expect(linked[1].viaEmbed).toBe(true);
    expect(byPath.has("C.md")).toBe(true);
  });

  it("笔记嵌入节点被剔除，图片嵌入保留", () => {
    const { app } = makeApp({ "A.md": "", "B.md": "" }, { B: "B.md" });
    const tree = parseMarkdown("![[B]]\n\n![[pic.png]]");

    removeNoteEmbeds(tree, app as never, "A.md");

    const json = JSON.stringify(tree);
    expect(json).not.toContain('"linkpath":"B"');
    expect(json).toContain('"linkpath":"pic.png"');
  });
});

describe("EPUB 递归成书", () => {
  it("递归全部层级、循环链接去重、笔记嵌入作为章节而不是缺失图片", async () => {
    const contents: Record<string, string> = {
      "A.md": "# A\n\n## A小节\n\n见 [[B#小节]]、[[#A小节]] 与 ![[C]]",
      "B.md": "# B\n\n## 小节\n\n回到 [[A]]",
      "C.md": "# C\n\n只有正文",
    };
    const { app } = makeApp(contents, { A: "A.md", B: "B.md", C: "C.md" });

    const result = await buildEpub(app as never, makeFile("A.md"));
    expect(result.chapterCount).toBe(3);
    expect(result.missing).toHaveLength(0);

    const files = unzipSync(result.bytes);
    const nav = new TextDecoder().decode(files["OEBPS/nav.xhtml"]);
    // 顺序：A → B → C
    expect(nav.indexOf(">A<")).toBeLessThan(nav.indexOf(">B<"));
    expect(nav.indexOf(">B<")).toBeLessThan(nav.indexOf(">C<"));

    const chapter1 = new TextDecoder().decode(files["OEBPS/text/chapter-1.xhtml"]);
    expect(chapter1).not.toContain("图片缺失");
    // 跨章链接落到 B 的小节锚点；同章链接落到自己的标题锚点
    expect(chapter1).toContain('href="chapter-2.xhtml#ch2-h2"');
    expect(chapter1).toContain('href="#ch1-h2"');
    const chapter2 = new TextDecoder().decode(files["OEBPS/text/chapter-2.xhtml"]);
    expect(chapter2).toContain('href="chapter-1.xhtml"');
  });
});
