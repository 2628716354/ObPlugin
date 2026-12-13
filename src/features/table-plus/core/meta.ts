/**
 * 表格增强注释的编解码。
 *
 * 格式（一行，放在表格最后一行之后）：
 *   %% obplugin-table: {"v":1,"w":[120,null,200]} %%
 *
 * 用 Obsidian 原生注释而不是 HTML 注释：HTML 注释在编辑（实时预览）模式下会以原文
 * 显示出来，`%%` 注释则在实时预览与阅读视图里都不渲染，只有源码模式可见。
 * 早期版本写入的 `<!-- obplugin-table: ... -->` 仍然兼容读取，写回时统一成 `%%` 形式。
 *
 * 设计约束：
 * - 只认领 `obplugin-table` 前缀，不碰 gogoga-table / TBLFM 等其他注释；
 * - 坏 JSON 不抛错，按「没有 meta」处理（增强失效，表格本身不受影响）；
 * - 未知键收进 `extra` 并在写回时保留，避免旧版本插件抹掉新字段；
 * - 只序列化非默认值，注释尽量短。
 */
import {
  H_ALIGNS,
  TABLE_COLORS,
  V_ALIGNS,
  emptyTableMeta,
  type HAlign,
  type TableColor,
  type TableMeta,
  type TableStyle,
  type VAlign,
} from "./types";

export const META_COMMENT_PREFIX = "obplugin-table:";
const COMMENT_RE = /%%\s*obplugin-table\s*:\s*([\s\S]*?)\s*%%/i;
/** v1.54.0 及更早版本写出的格式，仅用于读取 */
const LEGACY_COMMENT_RE = /<!--\s*obplugin-table\s*:\s*([\s\S]*?)-->/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asColor(value: unknown): TableColor | undefined {
  return typeof value === "string" && (TABLE_COLORS as readonly string[]).includes(value)
    ? (value as TableColor)
    : undefined;
}

function asAlign(value: unknown): HAlign | undefined {
  return typeof value === "string" && (H_ALIGNS as readonly string[]).includes(value)
    ? (value as HAlign)
    : undefined;
}

function asVAlign(value: unknown): VAlign | undefined {
  return typeof value === "string" && (V_ALIGNS as readonly string[]).includes(value)
    ? (value as VAlign)
    : undefined;
}

function asFlag(value: unknown): 0 | 1 | undefined {
  return value === 0 || value === 1 ? value : undefined;
}

/** A1 / B12 这类单元格地址：列字母 + 正整数行号 */
export function isCellAddress(key: string): boolean {
  return /^[A-Z]+[1-9]\d*$/.test(key);
}

/** 列字母（A、B、…、Z、AA）→ 0-based 下标；非法返回 -1 */
export function columnIndex(letters: string): number {
  if (!/^[A-Z]+$/.test(letters)) return -1;
  let index = 0;
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64);
  return index - 1;
}

/** 0-based 列下标 → 列字母 */
export function columnLetter(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rest = (n - 1) % 26;
    out = String.fromCharCode(65 + rest) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** 从一段文本（通常是紧邻表格的下一行）里解析 meta；没有注释返回 null */
export function parseTableComment(text: string): TableMeta | null {
  const match = COMMENT_RE.exec(text) ?? LEGACY_COMMENT_RE.exec(text);
  if (!match) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(match[1].trim());
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;

  const meta = emptyTableMeta();

  if (Array.isArray(raw.w)) {
    meta.w = raw.w.map((value) => {
      if (value === null) return null;
      const width = typeof value === "number" ? value : Number(value);
      // 太窄没法用，太宽会撑爆布局；超出范围的值直接丢弃而不是猜
      return Number.isFinite(width) && width >= 40 && width <= 2000 ? Math.round(width) : null;
    });
  }

  const readColorMap = (value: unknown, target: Record<string, TableColor>): void => {
    if (!isRecord(value)) return;
    for (const [key, cell] of Object.entries(value)) {
      const color = asColor(cell);
      if (color && isCellAddress(key.toUpperCase())) target[key.toUpperCase()] = color;
    }
  };
  readColorMap(raw.bg, meta.bg);
  readColorMap(raw.fg, meta.fg);

  const readAlignMap = (
    value: unknown,
    target: Record<string, HAlign>,
    read: (value: unknown) => HAlign | undefined,
  ): void => {
    if (!isRecord(value)) return;
    for (const [key, align] of Object.entries(value)) {
      if (columnIndex(key.toUpperCase()) < 0) continue;
      const parsed = read(align);
      if (parsed) target[key.toUpperCase()] = parsed;
    }
  };
  const readVAlignMap = (value: unknown, target: Record<string, VAlign>): void => {
    if (!isRecord(value)) return;
    for (const [key, align] of Object.entries(value)) {
      if (columnIndex(key.toUpperCase()) < 0) continue;
      const parsed = asVAlign(align);
      if (parsed) target[key.toUpperCase()] = parsed;
    }
  };
  readAlignMap(raw.align, meta.align, asAlign);
  readVAlignMap(raw.va, meta.va);

  if (raw.style === "default" || raw.style === "three-line") meta.style = raw.style as TableStyle;
  meta.zebra = asFlag(raw.zebra);
  meta.compact = asFlag(raw.compact);
  meta.sticky = asFlag(raw.sticky);
  meta.freeze = asFlag(raw.freeze);

  // 已知键之外的内容原样保留（包括将来版本的新字段）
  const known = new Set([
    "v",
    "w",
    "bg",
    "fg",
    "align",
    "va",
    "style",
    "zebra",
    "compact",
    "sticky",
    "freeze",
  ]);
  for (const [key, value] of Object.entries(raw)) {
    if (!known.has(key)) meta.extra[key] = value;
  }

  return meta;
}

/** 生成一行注释；完全没有覆盖项时返回空串（调用方应删除旧注释） */
export function serializeTableComment(meta: TableMeta): string {
  const payload: Record<string, unknown> = { v: 1, ...meta.extra };

  const widths = trimWidths(meta.w);
  if (widths.some((width) => width !== null)) payload.w = widths;

  if (Object.keys(meta.bg).length > 0) payload.bg = { ...meta.bg };
  if (Object.keys(meta.fg).length > 0) payload.fg = { ...meta.fg };
  if (Object.keys(meta.align).length > 0) payload.align = { ...meta.align };
  if (Object.keys(meta.va).length > 0) payload.va = { ...meta.va };
  if (meta.style && meta.style !== "default") payload.style = meta.style;
  if (meta.zebra !== undefined) payload.zebra = meta.zebra;
  if (meta.compact !== undefined) payload.compact = meta.compact;
  if (meta.sticky !== undefined) payload.sticky = meta.sticky;
  if (meta.freeze !== undefined) payload.freeze = meta.freeze;

  if (Object.keys(payload).every((key) => key === "v")) return "";
  return `%% ${META_COMMENT_PREFIX} ${JSON.stringify(payload)} %%`;
}

/** 去掉尾部 null，避免每次拖宽都把数组写得很长 */
function trimWidths(widths: readonly (number | null)[]): (number | null)[] {
  const result = [...widths];
  while (result.length > 0 && result[result.length - 1] === null) result.pop();
  return result;
}

/** 表格列数变化后，丢弃超出范围的列配置，避免错位套到别的列上 */
export function pruneMetaToColumns(meta: TableMeta, columns: number): TableMeta {
  const pruned: TableMeta = {
    ...meta,
    w: meta.w.slice(0, columns),
    bg: {},
    fg: {},
    align: {},
    va: {},
    extra: { ...meta.extra },
  };
  const inRange = (address: string): boolean => {
    const match = /^([A-Z]+)(\d+)$/.exec(address);
    return match !== null && columnIndex(match[1]) < columns;
  };
  for (const [key, value] of Object.entries(meta.bg)) if (inRange(key)) pruned.bg[key] = value;
  for (const [key, value] of Object.entries(meta.fg)) if (inRange(key)) pruned.fg[key] = value;
  for (const [key, value] of Object.entries(meta.align)) {
    if (columnIndex(key) < columns) pruned.align[key] = value;
  }
  for (const [key, value] of Object.entries(meta.va)) {
    if (columnIndex(key) < columns) pruned.va[key] = value;
  }
  return pruned;
}
