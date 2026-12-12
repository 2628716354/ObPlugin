import { describe, expect, it, vi } from "vitest";
import { unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONVERTERS,
  DOCLING_EXTENSIONS,
  DOCLING_FALLBACK_VERSION,
  converterById,
  converterList,
  doclingArchiveFormat,
  doclingAssetName,
  doclingDownloadUrl,
  doclingExecutableName,
  looksLikeDoclingMemoryCrash,
  normalizeConverterId,
  pdfPageCount,
  pickExecutable,
  supportsPath,
} from "../src/features/any-to-md/converters";
import { anyToMdMarker, isAnyToMdOutput, withMarker } from "../src/features/any-to-md/platform";

describe("转换器清单", () => {
  it("两个转换器的元数据", () => {
    const list = converterList();
    expect(list.map((converter) => converter.id)).toEqual(["anydoc", "docling"]);
    expect(CONVERTERS.docling.name).toBe("docling.rs");
    // 安装目录互相独立，避免两个运行时抢同一个目录
    expect(CONVERTERS.anydoc.dirName).toBe("anydoc");
    expect(CONVERTERS.docling.dirName).toBe("docling");
    // anydoc 是单个原生模块，docling 是压缩包
    expect(CONVERTERS.anydoc.archive).toBe("none");
    expect(CONVERTERS.docling.archive).toBe("archive");
  });

  it("版本查询接口各自独立", () => {
    expect(CONVERTERS.anydoc.releaseApi).toBe(
      "https://api.github.com/repos/firecrawl/anydoc/releases/latest",
    );
    expect(CONVERTERS.docling.releaseApi).toBe(
      "https://api.github.com/repos/docling-project/docling.rs/releases/latest",
    );
    expect(CONVERTERS.docling.fallbackVersion).toBe("2.100.1");
  });

  it("按设置值取转换器，非法值回退 anydoc", () => {
    expect(normalizeConverterId("docling")).toBe("docling");
    expect(normalizeConverterId("anydoc")).toBe("anydoc");
    expect(normalizeConverterId(undefined)).toBe("anydoc");
    expect(normalizeConverterId("markitdown")).toBe("anydoc");
    expect(converterById("docling").id).toBe("docling");
    expect(converterById(null).id).toBe("anydoc");
  });
});

describe("docling 平台映射", () => {
  it("映射出各平台资产名（带版本号）", () => {
    expect(doclingAssetName("win32", "x64", "2.100.1")).toBe(
      "docling-rs-v2.100.1-x86_64-pc-windows-msvc.zip",
    );
    expect(doclingAssetName("darwin", "arm64", "v2.100.1")).toBe(
      "docling-rs-v2.100.1-aarch64-apple-darwin.tar.gz",
    );
    expect(doclingAssetName("linux", "x64", "2.100.1")).toBe(
      "docling-rs-v2.100.1-x86_64-unknown-linux-gnu.tar.gz",
    );
    expect(doclingAssetName("linux", "arm64", "2.100.1")).toBe(
      "docling-rs-v2.100.1-aarch64-unknown-linux-gnu.tar.gz",
    );
  });

  it("没有对应资产的平台返回 null", () => {
    expect(doclingAssetName("darwin", "x64", "2.100.1")).toBeNull();
    expect(doclingAssetName("win32", "arm64", "2.100.1")).toBeNull();
    expect(doclingAssetName("win32", "ia32", "2.100.1")).toBeNull();
    expect(doclingAssetName("linux", "s390x", "2.100.1")).toBeNull();
    expect(doclingAssetName("freebsd", "x64", "2.100.1")).toBeNull();
  });

  it("兜底版本号与下载地址", () => {
    expect(DOCLING_FALLBACK_VERSION).toBe("2.100.1");
    const asset = "docling-rs-v2.100.1-x86_64-pc-windows-msvc.zip";
    const expected = `https://github.com/docling-project/docling.rs/releases/download/v2.100.1/${asset}`;
    expect(doclingDownloadUrl("2.100.1", asset)).toBe(expected);
    // 传带 v 的版本号时不能变成 vv2.100.1
    expect(doclingDownloadUrl("v2.100.1", asset)).toBe(expected);
    // 描述符上也保持一致（只有一个官方源）
    expect(CONVERTERS.docling.downloadUrls("v2.100.1", asset)).toEqual([expected]);
  });

  it("从未指定版本时用兜底版本", () => {
    expect(doclingAssetName("win32", "x64")).toBe(
      `docling-rs-v${DOCLING_FALLBACK_VERSION}-x86_64-pc-windows-msvc.zip`,
    );
  });

  it("资产名后缀决定压缩包类型", () => {
    expect(doclingArchiveFormat("docling-rs-v2.100.1-x86_64-pc-windows-msvc.zip")).toBe("zip");
    expect(doclingArchiveFormat("docling-rs-v2.100.1-aarch64-apple-darwin.tar.gz")).toBe("tar.gz");
    expect(doclingArchiveFormat("docling-rs-v2.100.1-x86_64-unknown-linux-gnu")).toBeNull();
  });

  it("从 release 标签取版本号，认不出时回退兜底版本", () => {
    expect(CONVERTERS.docling.versionFromTag("v2.100.1")).toBe("2.100.1");
    expect(CONVERTERS.docling.versionFromTag("nightly")).toBe("");
    expect(CONVERTERS.docling.versionFromTag(null)).toBe("");
  });
});

describe("docling 可执行文件", () => {
  it("只有 Windows 带 .exe", () => {
    expect(doclingExecutableName("win32")).toBe("docling-rs.exe");
    expect(doclingExecutableName("darwin")).toBe("docling-rs");
    expect(doclingExecutableName("linux")).toBe("docling-rs");
  });

  it("在解压条目里取层级最浅的可执行文件", () => {
    expect(pickExecutable(["docling-rs.exe"], "win32")).toBe("docling-rs.exe");
    expect(
      pickExecutable(["docling-rs-v2.100.1/docling-rs.exe", "README.md"], "win32"),
    ).toBe("docling-rs-v2.100.1/docling-rs.exe");
    // 根目录有就直接用根目录的，不再往子目录里找
    expect(
      pickExecutable(["nested/docling-rs.exe", "docling-rs.exe"], "win32"),
    ).toBe("docling-rs.exe");
    // 大小写不敏感（zip 里可能是 DOCLING-RS.EXE）
    expect(pickExecutable(["bin/DOCLING-RS.EXE"], "win32")).toBe("bin/DOCLING-RS.EXE");
  });

  it("找不到或平台不符时返回 null", () => {
    expect(pickExecutable([], "win32")).toBeNull();
    expect(pickExecutable(["README.md", "docling-rs"], "win32")).toBeNull();
    expect(pickExecutable(["docling-rs.exe"], "linux")).toBeNull();
    expect(pickExecutable(["docling-rs"], "linux")).toBe("docling-rs");
  });
});

describe("各转换器支持的格式", () => {
  it("anydoc 仍是原来的 21 项", () => {
    expect(CONVERTERS.anydoc.extensions).toHaveLength(21);
    expect(supportsPath(CONVERTERS.anydoc, "资料/报告.docx")).toBe(true);
    expect(supportsPath(CONVERTERS.anydoc, "资料/报告.XLSB")).toBe(true);
  });

  it("docling 只认现代格式（旧二进制 / ODF / RTF / EPUB 不列）", () => {
    for (const ext of ["docx", "pptx", "xlsx", "pdf", "html", "htm", "csv"]) {
      expect(DOCLING_EXTENSIONS).toContain(ext);
      expect(supportsPath(CONVERTERS.docling, `a.${ext.toUpperCase()}`)).toBe(true);
    }
    for (const ext of ["doc", "ppt", "xls", "odt", "ods", "odp", "rtf", "epub", "md"]) {
      expect(supportsPath(CONVERTERS.docling, `a.${ext}`)).toBe(false);
    }
  });

  it("扩展名清单都是小写、不含点", () => {
    for (const converter of converterList()) {
      for (const ext of converter.extensions) {
        expect(ext).toBe(ext.toLowerCase());
        expect(ext.startsWith(".")).toBe(false);
      }
    }
  });
});

describe("生成文件标记（决定能否原地覆盖）", () => {
  it("加标记后能被认出来，且标记是注释（阅读视图不可见）", () => {
    const text = withMarker("# 标题\n\n正文", "报告.pdf");
    expect(text.startsWith("<!-- anytomd")).toBe(true);
    expect(text).toContain("报告.pdf");
    expect(text.endsWith("# 标题\n\n正文")).toBe(true);
    expect(isAnyToMdOutput(text)).toBe(true);
  });

  it("用户自己写的同名 md 不会被认成生成物（不能覆盖）", () => {
    expect(isAnyToMdOutput("# 我的笔记\n\n正文")).toBe(false);
    // 只有开头才是标记，中间出现不算
    expect(isAnyToMdOutput("# 标题\n\n<!-- anytomd · 源文件：a.pdf -->")).toBe(false);
    // 前面有 BOM / 空行也能认
    expect(isAnyToMdOutput(`${anyToMdMarker("a.pdf")}\n\n正文`)).toBe(true);
  });
});

describe("docling 内存崩溃与分页兜底", () => {
  it("认得出 ONNX 的 bad allocation（要触发分页重试）", () => {
    expect(
      looksLikeDoclingMemoryCrash(
        "",
        "thread 'main' panicked at ...: memory allocation of 3392730 bytes failed",
      ),
    ).toBe(true);
    expect(looksLikeDoclingMemoryCrash("", "ONNX Runtime ExecuteKernel failed")).toBe(true);
    // 普通错误不能误判成内存崩溃，否则会白跑一遍分页
    expect(looksLikeDoclingMemoryCrash("", "Error: unsupported file format")).toBe(false);
  });

  it("能从 PDF 里读出页数（用于分页兜底）", () => {
    const file = join(tmpdir(), `obplugin-pages-${Date.now()}.pdf`);
    writeFileSync(file, "%PDF-1.7\n1 0 obj << /Type /Pages /Kids [2 0 R] /Count 14 >> endobj\n");
    const original = (globalThis as { require?: unknown }).require;
    vi.stubGlobal("require", createRequire(import.meta.url));
    try {
      expect(pdfPageCount(file)).toBe(14);
    } finally {
      unlinkSync(file);
      if (original === undefined) vi.unstubAllGlobals();
    }
  });

  it("读不到页数时返回 null（调用方给明确报错）", () => {
    const original = (globalThis as { require?: unknown }).require;
    vi.stubGlobal("require", createRequire(import.meta.url));
    try {
      expect(pdfPageCount(join(tmpdir(), "not-exists.pdf"))).toBeNull();
    } finally {
      if (original === undefined) vi.unstubAllGlobals();
    }
  });
});
