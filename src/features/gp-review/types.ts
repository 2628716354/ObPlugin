/**
 * GP复盘共享类型与常量（纯类型，不依赖 obsidian / DOM）。
 *
 * 目标复盘文件用三个一级标题分块：# 候选 / # 持有中 / # 归档；
 * 每只股票是一个 `## 股票名称` 小节，记录按时间流水追加成一张 Markdown 表格：
 *
 *   | 时间 | 机构热度 | 龙虎榜情况 | 说明 |
 *   | --- | --- | --- | --- |
 *   | 2026-12-23 09:05 | 红 | 振幅 | 早盘冲高卖一半 |
 *   | 2026-12-23 18:10 |  |  | 尾盘接回做T |
 *
 * 表头列由数据源字段固定（首列为「时间」，值为 `YYYY-MM-DD HH:mm`；兼容只有
 * `YYYY-MM-DD` 的旧日期行），一行一条、按时间正序（最新在最下面，追加式）；
 * 同一只股票同一天可以有多条。单元格内的 `|` 保存为 `\|`、换行保存为 `<br>`。
 */
export const GP_STATUSES = ["候选", "持有中", "归档"] as const;
export type GpStatus = (typeof GP_STATUSES)[number];

export interface GpField {
  /** 数据源「ID」列：字段唯一标识，改展示别名时用它对齐目标文件里的既有列 */
  id?: string;
  label: string;
  type: "enum" | "text";
  options: string[];
  /** 录入区宽度（百分比 1–100，来自数据源「宽度」列；未填则没有该属性） */
  width?: number;
}

export interface GpDataSource {
  title: string;
  fields: GpField[];
}

export interface GpRecordBlock {
  /** `YYYY-MM-DD HH:mm`；旧数据只有 `YYYY-MM-DD`（无时刻） */
  time: string;
  /** 字段名 → 单元格值（空单元格不存键；表格之外的旧列也原样保留） */
  values: Record<string, string>;
  /** 追加修订：每条是该记录下方「不带时间」的行，保留原记录、只叠加修改值 */
  revisions?: Record<string, string>[];
}

export interface GpEntryBlock {
  name: string;
  /** 不在记录表格里的手写行（备注 / 尚未迁移的旧字段行） */
  lines: string[];
  /** 时间流水记录，表格输入顺序（渲染时按时间正序，最新在最下面） */
  records: GpRecordBlock[];
}

export interface GpSection {
  heading: string;
  status: GpStatus | null;
  intro: string[];
  entries: GpEntryBlock[];
}

export interface GpReviewDocument {
  preamble: string[];
  sections: GpSection[];
  /** 记录表格的字段列顺序（不含「日期」列；数据源字段在前，旧列保留在后） */
  recordColumns: string[];
  /** 字段 ID → 当前展示列名；改「左列」别名时据此原地改名，不产生重复列 */
  columnAliases: Record<string, string>;
}

export interface GpRecordSnapshot {
  /** 版本标签：「原始记录」/「第 N 次追加」 */
  label: string;
  /** 该版本各字段值（按数据源别名解析成展示字段名） */
  fields: Record<string, string>;
}

export interface GpRecordView {
  time: string;
  /** 当前有效值（原记录叠加全部追加修订） */
  fields: Record<string, string>;
  /** 原始记录值（用于把过时项画删除线） */
  originalFields: Record<string, string>;
  revisions: Record<string, string>[];
  /** 追加修订产生的过往版本（原始记录 + 中间追加，不含当前值）；无追加时为空 */
  history: GpRecordSnapshot[];
}

export interface GpEntryView {
  name: string;
  status: GpStatus | null;
  records: GpRecordView[];
  /** 推算的建仓时间（最早一条「建仓」动作；找不到则最早一条流水） */
  openedTime: string;
  /** 旧格式（无日期记录）遗留在 `##` 下的字段值，用于迁移前兜底展示 */
  legacyFields: Record<string, string>;
}
