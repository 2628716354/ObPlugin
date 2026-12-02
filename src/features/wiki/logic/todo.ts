/**
 * Wiki 待办：把 ACP 的 plan 更新同步为 Markdown 清单。
 * 纯函数，方便单测；写入位置由 UI 决定（默认 `<wikiRoot>/todo.md`）。
 */

export interface TodoEntry {
  content: string;
  status: "pending" | "in_progress" | "completed" | string;
  priority?: string;
}

/** 把计划条目渲染成 todo.md 全文 */
export function renderTodo(entries: TodoEntry[], updatedAt: number): string {
  const lines: string[] = [
    "# LLM 待办",
    "",
    `> 由 ACP 计划自动同步于 ${formatTime(updatedAt)}。`,
    "",
  ];

  if (entries.length === 0) {
    lines.push("（暂无待办）", "");
    return lines.join("\n");
  }

  for (const entry of entries) {
    const checked = entry.status === "completed";
    const mark = checked ? "x" : " ";
    const prefix = entry.status === "in_progress" ? "⏳ " : "";
    lines.push(`- [${mark}] ${prefix}${entry.content}`);
  }
  lines.push("");
  return lines.join("\n");
}

/** 只更新计划内容，保留文件里的其他段落（标题与说明重新生成） */
export function syncTodo(existing: string | null, entries: TodoEntry[], updatedAt: number): string {
  const manual = extractManualSection(existing);
  const body = renderTodo(entries, updatedAt);
  return manual ? `${body}\n${manual}` : body;
}

/** 保留 `## 手动待办` 之后的内容，避免自动同步覆盖用户自己写的条目 */
function extractManualSection(existing: string | null): string {
  if (!existing) return "";
  const marker = "## 手动待办";
  const index = existing.indexOf(marker);
  if (index === -1) return "";
  return existing.slice(index).trim();
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number): string => value.toString().padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}
