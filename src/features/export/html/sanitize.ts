/**
 * 【HTML 导出：原始 HTML 消毒】
 *
 * 笔记里的手写 HTML 要原样进导出的单文件 HTML，但 `<script>` 与 `on*` 事件属性
 * 打开文件就会执行，必须在这里剥掉；`javascript:` 伪协议的 src / href 一并移除。
 * 只做导出安全所需的最小处理，不追求完整的 HTML 清洗器。
 */
export function sanitizeRawHtml(raw: string): string {
  let html = String(raw ?? "");
  // 整个 script 块（含内容）与单独的开闭标签
  html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  html = html.replace(/<\/?script\b[^>]*>/gi, "");
  // onload / onclick 等事件属性
  html = html.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // src / href / xlink:href 里的 javascript:
  html = html.replace(
    /(\b(?:href|src|xlink:href)\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    (match) => (/javascript:/i.test(match) ? "" : match),
  );
  return html;
}
