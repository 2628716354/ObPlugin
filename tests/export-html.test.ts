import { describe, expect, it } from "vitest";
import { App, TFile } from "obsidian";
import { parseMarkdown } from "../src/features/export/markdown/parse";
import type { ImageResolver } from "../src/features/export/images/resolve";
import { buildSingleFileHtml } from "../src/features/export/html/build";
import { parseWikiUrl, wikiLinkUrl } from "../src/features/export/markdown/wiki-link";
import {
  buildHeadingAnchors,
  headingAnchorKey,
  slugifyHeading,
} from "../src/features/export/render/anchors";
import { inlineHtmlAssets, normalizeAssetUrl } from "../src/features/export/html/inline-assets";
import { sanitizeRawHtml } from "../src/features/export/html/sanitize";

describe("标题锚点", () => {
  it("中文 / 空格 / 标点生成可读 id", () => {
    expect(slugifyHeading("写在 前面：第一 章")).toBe("写在_前面第一_章");
    expect(slugifyHeading("**加粗** 与 `代码`")).toBe("加粗_与_代码");
    expect(slugifyHeading("!!!")).toBe("section");
  });

  it("重复标题按出现顺序加后缀，链接取第一次", () => {
    const plan = buildHeadingAnchors(parseMarkdown("# 标题\n\n## 小节\n\n## 小节\n\n## 标题"));
    expect(plan.ids).toEqual(["标题", "小节", "小节_1", "标题_1"]);
    expect(plan.byText.get(headingAnchorKey("小节"))).toBe("小节");
    expect(plan.labels).toEqual(["标题", "小节", "小节", "标题"]);
  });

  it("prefix 模式生成顺序 id（EPUB 用）", () => {
    const plan = buildHeadingAnchors(parseMarkdown("# 一\n## 二"), { prefix: "ch1" });
    expect(plan.ids).toEqual(["ch1-h1", "ch1-h2"]);
    expect(plan.byText.get("二")).toBe("ch1-h2");
  });
});

describe("wiki 链接 url", () => {
  it("笔记 / 小节 / 别名都能往返解析", () => {
    const url = wikiLinkUrl("其他笔记#小节");
    expect(parseWikiUrl(url)).toEqual({ note: "其他笔记", heading: "小节" });
    expect(parseWikiUrl(wikiLinkUrl("#小节"))).toEqual({ note: "", heading: "小节" });
    expect(parseWikiUrl("https://example.com")).toBeNull();
  });
});

describe("HTML 消毒", () => {
  it("剥掉 script 与事件属性，保留正常标签", () => {
    const html = sanitizeRawHtml(
      '<div onclick="alert(1)"><script>alert(2)</script><img src="a.png" onerror="x()" /></div>',
    );
    expect(html).not.toContain("script");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("onerror");
    expect(html).toContain('<img src="a.png" />');
  });

  it("移掉 javascript: 链接", () => {
    expect(sanitizeRawHtml('<a href="javascript:alert(1)">x</a>')).not.toContain("javascript:");
  });
});

describe("HTML 资源内联", () => {
  it("只处理本地资源，外部地址与 data URI 原样保留", () => {
    expect(normalizeAssetUrl("https://a.com/x.png")).toBeNull();
    expect(normalizeAssetUrl("data:image/png;base64,xx")).toBeNull();
    expect(normalizeAssetUrl("#anchor")).toBeNull();
    expect(normalizeAssetUrl("./图%20片.png")).toBe("图 片.png");
  });

  it("内联 img / style 里的 url()，读不到时记入 missing", async () => {
    const html =
      '<p><img src="图.png" /></p><style>.a{background:url("bg.png")}</style>' +
      '<img src="missing.png" /><img src="https://a.com/x.png" />';
    const read = async (url: string) => (url === "图.png" || url === "bg.png" ? `data:${url}` : null);
    const result = await inlineHtmlAssets(html, read);
    expect(result.html).toContain('src="data:图.png"');
    expect(result.html).toContain('url("data:bg.png")');
    expect(result.html).toContain('src="https://a.com/x.png"');
    expect(result.missing).toContain("missing.png");
    expect(result.inlined).toBe(2);
  });
});

describe("HTML 单文件构建", () => {
  it("标题锚点、外链、图片与手写 HTML 资源都进同一个文件", async () => {
    const file = Object.assign(new TFile(), {
      path: "笔记.md",
      basename: "笔记",
      extension: "md",
    });
    const rawFile = Object.assign(new TFile(), { path: "raw.png", extension: "png" });
    const app = {
      metadataCache: { getFirstLinkpathDest: () => null },
      vault: {
        getAbstractFileByPath: (path: string) => (path === "raw.png" ? rawFile : null),
        readBinary: async () => new Uint8Array([137, 80, 78, 71]).buffer,
      },
    } as unknown as App;
    const makeImage = (linkpath: string) => ({
      ref: { linkpath, displayName: linkpath },
      image: {
        ref: { linkpath, displayName: linkpath },
        bytes: new Uint8Array([1, 2, 3]),
        meta: { format: "png" as const, width: 1, height: 1 },
      },
    });
    const resolver = {
      resolve: async (linkpath: string) => makeImage(linkpath),
    } as unknown as ImageResolver;

    const tree = parseMarkdown(
      "# 标题\n\n[[#标题]]\n\n[外链](https://example.com)\n\n![[图.png]]\n\n" +
        '<img src="raw.png" onerror="x()" />\n\n<script>alert(1)</script>',
    );
    const result = await buildSingleFileHtml(app, file, tree, resolver, {
      meta: { title: "笔记" },
    });

    expect(result.html).toContain('<h1 id="标题">');
    expect(result.html).toContain('href="#标题"');
    expect(result.html).toContain('href="https://example.com"');
    expect(result.html).toContain("data:image/png;base64,");
    expect(result.html).not.toContain("<script");
    expect(result.html).not.toContain("onerror");
    expect(result.missing).toEqual([]);
  });
});
