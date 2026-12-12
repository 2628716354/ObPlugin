import { describe, expect, it } from "vitest";
import {
  ANYDOC_FALLBACK_VERSION,
  SUPPORTED_EXTENSIONS,
  anydocAssetName,
  anydocDownloadUrl,
  anydocMirrorUrls,
  anydocPackageName,
  anydocReleaseApi,
  extensionOf,
  isConvertiblePath,
  joinPath,
  markdownTargetName,
  versionFromTag,
} from "../src/features/any-to-md/platform";

describe("anydoc 平台映射", () => {
  it("映射出各平台资产名", () => {
    expect(anydocAssetName("win32", "x64")).toBe("anydoc.win32-x64-msvc.node");
    expect(anydocAssetName("darwin", "arm64")).toBe("anydoc.darwin-arm64.node");
    expect(anydocAssetName("darwin", "x64")).toBe("anydoc.darwin-x64.node");
    expect(anydocAssetName("linux", "x64")).toBe("anydoc.linux-x64-gnu.node");
    expect(anydocAssetName("linux", "arm64")).toBe("anydoc.linux-arm64-gnu.node");
  });

  it("没有对应资产时返回 null", () => {
    expect(anydocAssetName("win32", "arm64")).toBeNull();
    expect(anydocAssetName("win32", "ia32")).toBeNull();
    expect(anydocAssetName("linux", "ia32")).toBeNull();
    expect(anydocAssetName("freebsd", "x64")).toBeNull();
    expect(anydocAssetName("android", "arm64")).toBeNull();
  });

  it("兜底版本号与下载地址", () => {
    expect(ANYDOC_FALLBACK_VERSION).toBe("0.2.5");
    const asset = "anydoc.win32-x64-msvc.node";
    const expected = `https://github.com/firecrawl/anydoc/releases/download/v0.2.5/${asset}`;
    expect(anydocDownloadUrl("0.2.5", asset)).toBe(expected);
    // 传带 v 的版本号时不能变成 vv0.2.5
    expect(anydocDownloadUrl("v0.2.5", asset)).toBe(expected);
    expect(anydocDownloadUrl(" 0.2.5 ", asset)).toBe(expected);
    expect(anydocReleaseApi()).toBe(
      "https://api.github.com/repos/firecrawl/anydoc/releases/latest",
    );
  });

  it("下载源顺序：jsDelivr → unpkg → GitHub", () => {
    const asset = "anydoc.win32-x64-msvc.node";
    expect(anydocPackageName(asset)).toBe("@firecrawl/anydoc-win32-x64-msvc");
    expect(anydocPackageName("anydoc.darwin-arm64.node")).toBe("@firecrawl/anydoc-darwin-arm64");
    const urls = anydocMirrorUrls("v0.2.5", asset);
    expect(urls).toHaveLength(3);
    expect(urls[0]).toBe(
      `https://cdn.jsdelivr.net/npm/@firecrawl/anydoc-win32-x64-msvc@0.2.5/${asset}`,
    );
    expect(urls[1]).toBe(`https://unpkg.com/@firecrawl/anydoc-win32-x64-msvc@0.2.5/${asset}`);
    // 最后一定回落到官方 Release，镜像全挂时仍然能装
    expect(urls[2]).toBe(anydocDownloadUrl("0.2.5", asset));
  });

  it("从 release 标签里取版本号", () => {
    expect(versionFromTag("v0.2.5")).toBe("0.2.5");
    expect(versionFromTag("0.2.5")).toBe("0.2.5");
    expect(versionFromTag(" v0.2.5 ")).toBe("0.2.5");
    expect(versionFromTag("v0.2.5-beta.1")).toBe("0.2.5-beta.1");
    expect(versionFromTag(undefined)).toBe("");
    expect(versionFromTag(null)).toBe("");
    expect(versionFromTag(205)).toBe("");
    expect(versionFromTag("latest")).toBe("");
  });
});

describe("支持格式判断", () => {
  it("扩展名清单是小写、不含点", () => {
    expect(SUPPORTED_EXTENSIONS).toHaveLength(21);
    for (const ext of SUPPORTED_EXTENSIONS) {
      expect(ext).toBe(ext.toLowerCase());
      expect(ext.startsWith(".")).toBe(false);
    }
    expect(SUPPORTED_EXTENSIONS).toContain("pdf");
    expect(SUPPORTED_EXTENSIONS).toContain("epub");
    expect(SUPPORTED_EXTENSIONS).toContain("xlsb");
  });

  it("取扩展名（兼容反斜杠路径与无扩展名）", () => {
    expect(extensionOf("资料/报告.docx")).toBe("docx");
    expect(extensionOf("资料\\报告.PDF")).toBe("pdf");
    expect(extensionOf("a.b.c.docx")).toBe("docx");
    expect(extensionOf("README")).toBe("");
    expect(extensionOf(".gitignore")).toBe("");
    expect(extensionOf("目录/")).toBe("");
  });

  it("只认清单里的格式，大小写不敏感", () => {
    expect(isConvertiblePath("报告.docx", SUPPORTED_EXTENSIONS)).toBe(true);
    expect(isConvertiblePath("资料\\表格.XLSX", SUPPORTED_EXTENSIONS)).toBe(true);
    expect(isConvertiblePath("资料/扫描.PDF", SUPPORTED_EXTENSIONS)).toBe(true);
    expect(isConvertiblePath("笔记.md", SUPPORTED_EXTENSIONS)).toBe(false);
    expect(isConvertiblePath("图片.png", SUPPORTED_EXTENSIONS)).toBe(false);
    expect(isConvertiblePath("README", SUPPORTED_EXTENSIONS)).toBe(false);
    expect(isConvertiblePath("", SUPPORTED_EXTENSIONS)).toBe(false);
  });

  it("扩展名清单由调用方给出（不同转换器支持范围不同）", () => {
    const onlyPdf = ["pdf"];
    expect(isConvertiblePath("报告.pdf", onlyPdf)).toBe(true);
    expect(isConvertiblePath("报告.docx", onlyPdf)).toBe(false);
    expect(isConvertiblePath("报告.docx", [])).toBe(false);
  });
});

describe("路径工具", () => {
  it("拼接时去掉多余的重复分隔符", () => {
    expect(joinPath("D:/.obplugin", "docling")).toBe("D:/.obplugin/docling");
    expect(joinPath("D:/.obplugin/", "/docling/")).toBe("D:/.obplugin/docling");
    expect(joinPath("", "bin", "anydoc")).toBe("bin/anydoc");
    expect(joinPath("only")).toBe("only");
  });
});

describe("目标 Markdown 文件名", () => {
  it("同名 .md 依次加 (1)、(2)", () => {
    expect(markdownTargetName(new Set(), "报告.docx")).toBe("报告.md");
    expect(markdownTargetName(new Set(["报告.md"]), "报告.docx")).toBe("报告 (1).md");
    expect(markdownTargetName(new Set(["报告.md", "报告 (1).md"]), "报告.docx")).toBe(
      "报告 (2).md",
    );
  });

  it("主名里的点保留，只换最后一段扩展名", () => {
    expect(markdownTargetName(new Set(), "2026.12 季度总结.pptx")).toBe("2026.12 季度总结.md");
  });

  it("大小写不敏感时把 A.md 与 a.md 视为冲突", () => {
    expect(markdownTargetName(new Set(["a.md"]), "A.docx", true)).toBe("A (1).md");
    expect(markdownTargetName(new Set(["a.md"]), "A.docx", false)).toBe("A.md");
  });
});
