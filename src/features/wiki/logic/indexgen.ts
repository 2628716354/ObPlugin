/**
 * Wiki 索引生成：把页面列表渲染成 index.md。
 * 每次 ingest / lint 后重建，保证索引与页面一致。
 */
import { isUnder, normalizeVaultPath, titleFromPath } from "./paths";

export interface WikiPageRef {
  path: string;
  title?: string;
}

/**
 * 生成索引。
 * @param baseDir 页面所在根目录（通常是 `<wikiRoot>/wiki`）；不传时自动按 `/wiki/` 截断
 */
export function renderIndex(
  pages: WikiPageRef[],
  updatedAt: number,
  baseDir = "",
): string {
  const lines: string[] = [
    "# LLM Wiki 索引",
    "",
    `> 自动生成，请勿手工编辑。最近更新：${formatTime(updatedAt)}。`,
    "",
  ];

  if (pages.length === 0) {
    lines.push("（暂无页面）", "");
    return lines.join("\n");
  }

  const groups = new Map<string, WikiPageRef[]>();
  for (const page of pages) {
    const normalized = normalizeVaultPath(page.path);
    const relative = relativize(normalized, baseDir);
    const segments = relative.split("/");
    // 以页面所在目录分组；直接位于 wiki 根部的页面归到「根目录」
    const key = segments.length > 1 ? segments.slice(0, -1).join("/") : "根目录";
    const list = groups.get(key) ?? [];
    list.push({ ...page, path: normalized });
    groups.set(key, list);
  }

  for (const key of [...groups.keys()].sort((a, b) => a.localeCompare(b, "zh-CN"))) {
    lines.push(`## ${key}`, "");
    const list = groups
      .get(key)!
      .slice()
      .sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
    for (const page of list) {
      const title = page.title?.trim() || titleFromPath(page.path);
      const link = page.path.replace(/\.md$/i, "");
      lines.push(`- [[${link}|${title}]]`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** 去掉 baseDir 前缀；未提供时尝试按 `/wiki/` 截断 */
function relativize(path: string, baseDir: string): string {
  const base = normalizeVaultPath(baseDir);
  if (base && isUnder(base, path)) {
    return path.slice(base.length).replace(/^\/+/, "");
  }
  const marker = "/wiki/";
  const index = path.lastIndexOf(marker);
  return index === -1 ? path : path.slice(index + marker.length);
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number): string => value.toString().padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}
