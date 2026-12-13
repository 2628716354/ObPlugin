/**
 * HTML / XML 文本转义：全项目唯一实现。
 *
 * 原来 export 的 docx、render、pdf 三条链路各写一份（`escapeXml` / `escapeHtml` /
 * `escapeTemplateText`），差异只在是否转义单引号。注意 `escapeAttr`（设置模板用）
 * 不在这里：属性值里少转 `>` 是有意的，避免多出 `&gt;` 字样。
 */

/** HTML 文本 / 属性：转义 `& < > "` */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** XML 文本 / 属性：在 HTML 基础上再转义单引号（`'` → `&apos;`） */
export function escapeXml(text: string): string {
  return escapeHtml(text).replace(/'/g, "&apos;");
}
