/**
 * GP复盘：对外统一入口（纯逻辑，不依赖 obsidian / DOM）。
 *
 * 子模块按职责拆分：
 * - `types.ts`：共享类型与 `GP_STATUSES`；
 * - `time.ts`：日期 / 时刻解析、格式化、星期与同分钟顺延；
 * - `markdown-table.ts`：Markdown 表格行拆分 / 单元格转义；
 * - `data-source.ts`：数据源表格「左列 | 类型」+ 可选「ID」「宽度」解析；
 * - `document.ts`：目标复盘文件（候选 / 持有中 / 归档 + `## 股票` 小节）解析、渲染、模板与克隆；
 * - `legacy.ts`：旧 `- 字段：值` 行读取 / 写入；
 * - `entries.ts`：时间流水记录的增删改、状态搬移、列别名同步、旧格式迁移与界面视图；
 * - `screenshot.ts`：复盘截图识别、`|500` 宽度补全与小节正文追加。
 *
 * 外部（UI / 测试）从这里导入即可；子模块之间不反向引用本入口，避免导入成环。
 */
export { GP_STATUSES } from "./types";
export type {
  GpDataSource,
  GpEntryBlock,
  GpEntryView,
  GpField,
  GpRecordBlock,
  GpRecordSnapshot,
  GpRecordView,
  GpReviewDocument,
  GpSection,
  GpStatus,
} from "./types";
export {
  formatGpDate,
  formatGpDateTime,
  gpWeekdayLabel,
  isGpDate,
  parseGpRecordTime,
  recordClockPart,
  recordDatePart,
  resolveRecordTime,
} from "./time";
export { parseGpDataSource, resolveGpFieldSpan } from "./data-source";
export {
  ensureReviewTemplate,
  parseReviewDocument,
  renderReviewDocument,
  statusOfHeading,
} from "./document";
export { getEntryFieldValue, getRecordFieldValue, setEntryFieldValue } from "./legacy";
export {
  addReviewEntry,
  addReviewRecord,
  appendReviewRecordRevision,
  deleteReviewEntry,
  deleteReviewRecord,
  effectiveRecordFields,
  entryOpenedTime,
  listReviewEntries,
  migrateLegacyReviewEntries,
  moveReviewEntry,
  resolveActionField,
  sortEntryViewsForDisplay,
  sortReviewEntriesByOpenTime,
  syncGpRecordColumns,
  updateReviewRecord,
} from "./entries";
export {
  appendReviewEntryLines,
  hasReviewEntryScreenshot,
  normalizeGpScreenshotWidths,
  withGpImageWidth,
} from "./screenshot";
