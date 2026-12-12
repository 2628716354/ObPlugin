/**
 * 表格增强的共享类型与常量。
 *
 * 数据放在表格下方的 HTML 注释里（见 meta.ts），表格本体始终是标准 GFM：
 * 注释只是「增强配置」，删掉它表格内容毫发无损。
 */

/** 主题语义色：实际颜色由 styles.css 用 Obsidian 变量派生，明暗主题都可读 */
export const TABLE_COLORS = ["gray", "red", "orange", "yellow", "green", "blue", "purple"] as const;
export type TableColor = (typeof TABLE_COLORS)[number];

export type TableStyle = "default" | "three-line";
export type HAlign = "left" | "center" | "right";
export type VAlign = "top" | "middle" | "bottom";

export const H_ALIGNS: readonly HAlign[] = ["left", "center", "right"];
export const V_ALIGNS: readonly VAlign[] = ["top", "middle", "bottom"];

/** 单表覆盖项；0/1 表示显式覆盖全局开关，缺省跟随全局 */
export interface TableMeta {
  /** 格式版本，目前固定 1 */
  v: 1;
  /** 每列宽度（px）；null / 缺省 = 自动 */
  w: (number | null)[];
  /** 单元格背景色，键为 A1 / B2 这类地址（行 1 = 表头） */
  bg: Record<string, TableColor>;
  /** 单元格文字色 */
  fg: Record<string, TableColor>;
  /** 按列设置水平对齐，键为列字母 */
  align: Record<string, HAlign>;
  /** 按列设置垂直对齐 */
  va: Record<string, VAlign>;
  style?: TableStyle;
  zebra?: 0 | 1;
  compact?: 0 | 1;
  sticky?: 0 | 1;
  freeze?: 0 | 1;
  /**
   * 解析时遇到的未知键原样保留：将来版本新增字段时，旧插件不会把它们抹掉。
   * 序列化时平铺回 JSON 顶层。
   */
  extra: Record<string, unknown>;
}

/** 全局默认（来自设置卡片） */
export interface TablePlusDefaults {
  /** 总开关；缺省视为启用（老配置归一化后一定有值） */
  enabled?: boolean;
  zebra: boolean;
  compact: boolean;
  threeLine: boolean;
  stickyHeader: boolean;
  freezeFirstColumn: boolean;
}

export function emptyTableMeta(): TableMeta {
  return { v: 1, w: [], bg: {}, fg: {}, align: {}, va: {}, extra: {} };
}
