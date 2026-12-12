import { describe, expect, it } from "vitest";
import {
  DEFAULT_PDF_SETTINGS,
  PDF_PAGE_SIZES,
  buildHeaderFooterTemplate,
  buildPageCss,
  hasHeaderFooter,
  normalizePageSize,
  normalizePdfSettings,
  parseMargin,
  resolvePdfSettings,
  toPrintMargins,
} from "../src/features/export/pdf/options";

describe("PDF 排版参数：规整", () => {
  it("空值 / 损坏输入回落到完整默认值", () => {
    for (const raw of [null, undefined, 0, "broken", [], true]) {
      expect(normalizePdfSettings(raw)).toEqual(DEFAULT_PDF_SETTINGS);
    }
  });

  it("每次返回新对象，不与默认值共享引用", () => {
    const first = normalizePdfSettings(null);
    first.pageSize = "Legal";

    expect(normalizePdfSettings(null).pageSize).toBe(DEFAULT_PDF_SETTINGS.pageSize);
    expect(DEFAULT_PDF_SETTINGS.pageSize).toBe("A4");
  });

  it("纸张尺寸大小写不敏感，未知尺寸回落默认", () => {
    expect(normalizePageSize("legal")).toBe("Legal");
    expect(normalizePageSize("  A5 ")).toBe("A5");
    expect(normalizePageSize("B5")).toBe(DEFAULT_PDF_SETTINGS.pageSize);
    expect(normalizePageSize(42)).toBe(DEFAULT_PDF_SETTINGS.pageSize);
    expect(PDF_PAGE_SIZES).toContain(DEFAULT_PDF_SETTINGS.pageSize);
  });

  it("页边距支持毫米 / 厘米 / 英寸与纯数字，越界夹紧", () => {
    expect(parseMargin(20)).toBe(20);
    expect(parseMargin("12mm")).toBe(12);
    expect(parseMargin("1.2cm")).toBe(12);
    expect(parseMargin("0.5in")).toBe(12.7);
    expect(parseMargin("0.5 英寸")).toBe(12.7);
    expect(parseMargin(-5)).toBe(0);
    expect(parseMargin(999)).toBe(60);
    expect(parseMargin("12.34mm")).toBe(12.3);
  });

  it("无法识别的页边距返回 null，交给调用方回落", () => {
    for (const raw of ["", "abc", "12pt", null, undefined, {}, Number.NaN]) {
      expect(parseMargin(raw)).toBeNull();
    }
  });

  it("字段类型非法时逐项回落，不影响其他字段", () => {
    const settings = normalizePdfSettings({
      pageSize: "Letter",
      margin: "坏值",
      printBackground: "yes",
      header: 42,
      footer: "第 {page} 页",
    });

    expect(settings).toEqual({
      pageSize: "Letter",
      margin: DEFAULT_PDF_SETTINGS.margin,
      printBackground: DEFAULT_PDF_SETTINGS.printBackground,
      header: DEFAULT_PDF_SETTINGS.header,
      footer: "第 {page} 页",
    });
  });
});

describe("PDF 排版参数：front matter 覆盖", () => {
  const base = { ...DEFAULT_PDF_SETTINGS, pageSize: "A4" as const, margin: 20 };

  it("中划线键覆盖对应字段", () => {
    const resolved = resolvePdfSettings(base, {
      "pdf-page-size": "A5",
      "pdf-margin": "10mm",
      "pdf-print-background": false,
      "pdf-header": "{title}",
      "pdf-footer": "",
    });

    expect(resolved).toEqual({
      pageSize: "A5",
      margin: 10,
      printBackground: false,
      header: "{title}",
      footer: "",
    });
  });

  it("驼峰键同样生效", () => {
    const resolved = resolvePdfSettings(base, {
      pdfPageSize: "Legal",
      pdfMargin: 12,
      pdfFooter: "共 {total} 页",
    });

    expect(resolved.pageSize).toBe("Legal");
    expect(resolved.margin).toBe(12);
    expect(resolved.footer).toBe("共 {total} 页");
  });

  it("非法值忽略该项，保留设置里的值", () => {
    const resolved = resolvePdfSettings(base, {
      "pdf-page-size": "B5",
      "pdf-margin": "很宽",
      "pdf-header": 42,
    });

    expect(resolved.pageSize).toBe("A4");
    expect(resolved.margin).toBe(20);
    expect(resolved.header).toBe(DEFAULT_PDF_SETTINGS.header);
  });

  it("没有 front matter 时原样返回规整后的设置", () => {
    for (const frontmatter of [undefined, null, {}, [], "text"]) {
      expect(resolvePdfSettings(base, frontmatter)).toEqual(base);
    }
  });
});

describe("PDF 排版参数：打印参数生成", () => {
  it("@page 只有一处来源，尺寸与页边距一致", () => {
    expect(buildPageCss({ ...DEFAULT_PDF_SETTINGS, pageSize: "A3", margin: 12 })).toBe(
      "@page { size: A3; margin: 12mm; }",
    );
  });

  it("页边距换算成英寸（Electron margins 单位）", () => {
    expect(toPrintMargins({ ...DEFAULT_PDF_SETTINGS, margin: 25.4 }).top).toBe(1);
    expect(toPrintMargins({ ...DEFAULT_PDF_SETTINGS, margin: 20 })).toEqual({
      top: 0.7874,
      bottom: 0.7874,
      left: 0.7874,
      right: 0.7874,
    });
    expect(toPrintMargins({ ...DEFAULT_PDF_SETTINGS, margin: 0 })).toEqual({
      top: 0,
      bottom: 0,
      left: 0,
      right: 0,
    });
  });

  it("两个模板都空时整块关闭页眉页脚", () => {
    expect(hasHeaderFooter({ ...DEFAULT_PDF_SETTINGS, header: "", footer: "" })).toBe(false);
    expect(hasHeaderFooter({ ...DEFAULT_PDF_SETTINGS, header: "  ", footer: "\n" })).toBe(false);
    expect(hasHeaderFooter(DEFAULT_PDF_SETTINGS)).toBe(true);
  });
});

describe("PDF 排版参数：页眉页脚模板", () => {
  it("空模板返回空串（不渲染空白条）", () => {
    expect(buildHeaderFooterTemplate("", "笔记")).toBe("");
    expect(buildHeaderFooterTemplate("   \n ", "笔记")).toBe("");
  });

  it("占位符替换成 Chromium 认得的 span", () => {
    const html = buildHeaderFooterTemplate("第 {page} 页 / 共 {total} 页 {date}", "笔记");

    expect(html).toContain('<span class="pageNumber"></span>');
    expect(html).toContain('<span class="totalPages"></span>');
    expect(html).toContain('<span class="date"></span>');
    expect(html).toContain("width:100%");
    expect(html.startsWith("<div style=")).toBe(true);
  });

  it("{title} 替换为当前笔记标题并转义", () => {
    expect(buildHeaderFooterTemplate("{title}", 'A & B <C> "D"')).toContain(
      "A &amp; B &lt;C&gt; &quot;D&quot;",
    );
  });

  it("未知占位符与自定义 HTML 原样保留", () => {
    const html = buildHeaderFooterTemplate('<b class="x">{unknown}</b>', "笔记");

    expect(html).toContain('<b class="x">{unknown}</b>');
  });

  it("默认页脚带页码", () => {
    const html = buildHeaderFooterTemplate(DEFAULT_PDF_SETTINGS.footer, "笔记");

    expect(html).toContain('class="pageNumber"');
    expect(html).toContain('class="totalPages"');
  });
});
