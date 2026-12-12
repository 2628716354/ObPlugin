/**
 * 【PDF 排版参数】
 * 页面尺寸 / 页边距 / 打印背景 / 页眉页脚，以及笔记 front matter 的逐篇覆盖。
 *
 * 纯逻辑（不依赖 obsidian 与 DOM），供设置面板、打印层与单元测试共用：
 * - 设置面板只负责把值写进 settings，校验与夹紧都走 normalizePdfSettings
 * - 打印层用 buildPageCss 生成 @page（预览也用它）＋ toPrintMargins 转成英寸
 * - 页眉页脚用 `{title}` `{page}` `{total}` `{date}` 占位符，由这里替换成
 *   Chromium 认得的 span，避免用户直接面对 Electron 的模板规则
 */

/** 支持的纸张尺寸（与 Electron printToPDF 的 pageSize 取值一致） */
export const PDF_PAGE_SIZES = ["A4", "A3", "A5", "Letter", "Legal"] as const;

export type PdfPageSize = (typeof PDF_PAGE_SIZES)[number];

/** 各纸张的纵向尺寸（毫米）：预览按真实比例排版，打印交给 Chromium */
export const PDF_PAGE_MILLIMETERS: Record<PdfPageSize, { width: number; height: number }> = {
  A4: { width: 210, height: 297 },
  A3: { width: 297, height: 420 },
  A5: { width: 148, height: 210 },
  Letter: { width: 215.9, height: 279.4 },
  Legal: { width: 215.9, height: 355.6 },
};

export interface PdfSettings {
  /** 纸张尺寸 */
  pageSize: PdfPageSize;
  /** 页边距（毫米，四边相同） */
  margin: number;
  /** 是否打印背景色 / 背景图 */
  printBackground: boolean;
  /** 页眉模板，空串表示不打印页眉 */
  header: string;
  /** 页脚模板，空串表示不打印页脚 */
  footer: string;
}

export const DEFAULT_PDF_SETTINGS: PdfSettings = {
  pageSize: "A4",
  margin: 20,
  printBackground: true,
  header: "",
  footer: "{page} / {total}",
};

/** 页边距允许范围（毫米）；下限 0 是为了满版封面这类需求 */
const MARGIN_MIN = 0;
const MARGIN_MAX = 60;

/** 一毫米等于多少英寸（Electron 的 margins 单位是英寸） */
const MM_PER_INCH = 25.4;

type Dict = Record<string, unknown>;

function record(value: unknown): Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Dict)
    : {};
}

/**
 * 解析页边距：支持纯数字（毫米）、`12mm`、`1.2cm`、`0.5in`。
 * 无法识别时返回 null，让调用方决定回落默认值。
 */
export function parseMargin(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? clampMargin(value) : null;
  }
  if (typeof value !== "string") return null;

  const text = value.trim().toLowerCase();
  const matched = /^(-?\d+(?:\.\d+)?)\s*(mm|cm|in|inch|英寸|毫米|厘米)?$/.exec(text);
  if (!matched) return null;

  const amount = Number(matched[1]);
  if (!Number.isFinite(amount)) return null;
  switch (matched[2]) {
    case "cm":
    case "厘米":
      return clampMargin(amount * 10);
    case "in":
    case "inch":
    case "英寸":
      return clampMargin(amount * MM_PER_INCH);
    default:
      return clampMargin(amount);
  }
}

/** 夹紧到合法区间并保留一位小数（0.1mm 精度足够，避免浮点噪声写进配置） */
function clampMargin(value: number): number {
  const bounded = Math.min(MARGIN_MAX, Math.max(MARGIN_MIN, value));
  return Math.round(bounded * 10) / 10;
}

/** 识别纸张尺寸（大小写不敏感）；无法识别返回 null */
function matchPageSize(value: unknown): PdfPageSize | null {
  if (typeof value !== "string") return null;
  const text = value.trim().toLowerCase();
  return PDF_PAGE_SIZES.find((size) => size.toLowerCase() === text) ?? null;
}

export function normalizePageSize(value: unknown): PdfPageSize {
  return matchPageSize(value) ?? DEFAULT_PDF_SETTINGS.pageSize;
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

/**
 * 读取设置面板存下来的 PDF 参数；字段缺失或类型非法时逐项回落默认值。
 * 每次都返回新对象，不与 DEFAULT_PDF_SETTINGS 共享引用。
 */
export function normalizePdfSettings(value: unknown): PdfSettings {
  const data = record(value);
  return {
    pageSize: normalizePageSize(data.pageSize),
    margin: parseMargin(data.margin) ?? DEFAULT_PDF_SETTINGS.margin,
    printBackground:
      typeof data.printBackground === "boolean"
        ? data.printBackground
        : DEFAULT_PDF_SETTINGS.printBackground,
    header: text(data.header, DEFAULT_PDF_SETTINGS.header),
    footer: text(data.footer, DEFAULT_PDF_SETTINGS.footer),
  };
}

/* ============================ front matter 覆盖 ============================ */

/**
 * front matter 里可覆盖的键（中划线写法是主推格式，驼峰兼容习惯写法）。
 * 只对当前这一篇生效，不会写回设置。
 */
const FRONTMATTER_KEYS: Record<keyof PdfSettings, string[]> = {
  pageSize: ["pdf-page-size", "pdfPageSize"],
  margin: ["pdf-margin", "pdfMargin"],
  printBackground: ["pdf-print-background", "pdfPrintBackground"],
  header: ["pdf-header", "pdfHeader"],
  footer: ["pdf-footer", "pdfFooter"],
};

/** 按别名顺序取第一个存在的值 */
function pick(frontmatter: Dict, keys: string[]): unknown {
  for (const key of keys) {
    if (key in frontmatter && frontmatter[key] !== null && frontmatter[key] !== undefined) {
      return frontmatter[key];
    }
  }
  return undefined;
}

/**
 * 把设置与笔记 front matter 合并成这一篇实际生效的 PDF 参数。
 * front matter 里写了非法值时忽略该项、沿用设置值（不因为一处写错就整篇导不出）。
 */
export function resolvePdfSettings(settings: PdfSettings, frontmatter: unknown): PdfSettings {
  const base = normalizePdfSettings(settings);
  const data = record(frontmatter);

  const rawPageSize = matchPageSize(pick(data, FRONTMATTER_KEYS.pageSize));
  if (rawPageSize) base.pageSize = rawPageSize;

  const rawMargin = parseMargin(pick(data, FRONTMATTER_KEYS.margin));
  if (rawMargin !== null) base.margin = rawMargin;

  const rawBackground = pick(data, FRONTMATTER_KEYS.printBackground);
  if (typeof rawBackground === "boolean") base.printBackground = rawBackground;

  const rawHeader = pick(data, FRONTMATTER_KEYS.header);
  if (typeof rawHeader === "string") base.header = rawHeader;

  const rawFooter = pick(data, FRONTMATTER_KEYS.footer);
  if (typeof rawFooter === "string") base.footer = rawFooter;

  return base;
}

/* ============================ 打印参数 ============================ */

/** 打印 CSS 的 @page：页面尺寸与页边距都只从这里出，保证预览与打印一致 */
export function buildPageCss(settings: PdfSettings): string {
  return `@page { size: ${settings.pageSize}; margin: ${settings.margin}mm; }`;
}

/** Electron printToPDF 的 margins（单位英寸，四边相同） */
export function toPrintMargins(settings: PdfSettings): {
  top: number;
  bottom: number;
  left: number;
  right: number;
} {
  const inch = Math.round((settings.margin / MM_PER_INCH) * 10000) / 10000;
  return { top: inch, bottom: inch, left: inch, right: inch };
}

/** 是否要打印页眉 / 页脚（两个模板都空时整块关掉，避免白占页边距） */
export function hasHeaderFooter(settings: PdfSettings): boolean {
  return Boolean(settings.header.trim() || settings.footer.trim());
}

/* ============================ 页眉页脚模板 ============================ */

/** 页眉页脚文字统一这一套样式：Chromium 只认模板里的行内样式 */
const TEMPLATE_STYLE =
  "width:100%;box-sizing:border-box;padding:0 6mm;font-size:9px;line-height:1.2;color:#666;font-family:'Microsoft YaHei','PingFang SC',sans-serif;";

const PLACEHOLDER: Record<string, string> = {
  // Chromium 会把这几个 span 替换成真实内容；{title} 我们自己替换
  page: '<span class="pageNumber"></span>',
  total: '<span class="totalPages"></span>',
  date: '<span class="date"></span>',
};

/** 模板里的 HTML 属性转义，只用于我们自己填进去的标题 */
function escapeTemplateText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * 把用户模板（`第 {page} 页 / 共 {total} 页`）转成 Chromium 的页眉页脚 HTML。
 * 空模板返回空串 —— 打印层据此关闭 header/footer，不渲染空白条。
 */
export function buildHeaderFooterTemplate(template: string, title: string): string {
  const trimmed = template.trim();
  if (!trimmed) return "";

  const body = trimmed
    .replace(/\{title\}/g, escapeTemplateText(title))
    .replace(/\{(page|total|date)\}/g, (_all, key: string) => PLACEHOLDER[key]);

  return `<div style="${TEMPLATE_STYLE}">${body}</div>`;
}
