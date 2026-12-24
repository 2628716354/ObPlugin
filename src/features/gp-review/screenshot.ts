/**
 * GP复盘操作截图相关纯逻辑（不依赖 obsidian / DOM）：
 * 图片格式识别、是否已有复盘图片、`|500` 宽度补全、小节正文追加。
 */
import { cloneDocument } from "./document";
import type { GpReviewDocument } from "./types";

const IMAGE_EMBED_PATTERN = /!\[\[[^\]]+\]\]|!\[[^\]]*\]\([^)]+\)/;
const GP_SCREENSHOT_EMBED = /!\[\[GP截图-[^\]]+\]\]|!\[[^\]]*\]\([^)]*GP截图-[^)]+\)/g;

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "avif",
  "svg",
]);

/** 由文件名或 MIME 推断图片扩展名；非图片返回 null，统一存小写 jpg */
export function imageExtension(file: Pick<File, "name" | "type">): string | null {
  const fromName = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (IMAGE_EXTENSIONS.has(fromName)) return fromName === "jpeg" ? "jpg" : fromName;
  const fromMime = file.type.split("/")[1]?.toLowerCase() ?? "";
  if (IMAGE_EXTENSIONS.has(fromMime)) return fromMime === "jpeg" ? "jpg" : fromMime;
  return null;
}

/** 该股票小节是否已有复盘图片（维基或 Markdown 图片嵌入） */
export function hasReviewEntryScreenshot(doc: GpReviewDocument, name: string): boolean {
  for (const section of doc.sections) {
    const entry = section.entries.find((item) => item.name === name);
    if (entry) return entry.lines.some((line) => IMAGE_EMBED_PATTERN.test(line));
  }
  return false;
}

/** 给 Obsidian 图片嵌入补 `|500` 宽度限制；已有尺寸 / 别名则保留不动 */
export function withGpImageWidth(link: string, width = 500): string {
  const trimmed = link.trim();
  if (trimmed.startsWith("![[") && trimmed.endsWith("]]")) {
    const inner = trimmed.slice(3, -2);
    return inner.includes("|") ? trimmed : `![[${inner}|${width}]]`;
  }
  const md = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(trimmed);
  if (md && !md[1].includes("|")) return `![${md[1]}|${width}](${md[2]})`;
  return trimmed;
}

/** 打开时把旧版已插入、尚未带 |500 的复盘截图补齐宽度限制 */
export function normalizeGpScreenshotWidths(doc: GpReviewDocument): GpReviewDocument {
  let changed = false;
  const next = cloneDocument(doc);
  for (const section of next.sections) {
    for (const entry of section.entries) {
      entry.lines = entry.lines.map((line) =>
        line.replace(GP_SCREENSHOT_EMBED, (embed) => {
          const sized = withGpImageWidth(embed);
          if (sized !== embed) changed = true;
          return sized;
        }),
      );
    }
  }
  return changed ? next : doc;
}

/** 在指定股票小节追加若干行（如操作截图链接），保留原有流水表与手写内容 */
export function appendReviewEntryLines(
  doc: GpReviewDocument,
  name: string,
  lines: readonly string[],
): GpReviewDocument {
  const cleaned = lines.map((line) => line.trim()).filter(Boolean);
  if (cleaned.length === 0) return doc;
  const next = cloneDocument(doc);
  for (const section of next.sections) {
    const entry = section.entries.find((item) => item.name === name);
    if (!entry) continue;
    while (entry.lines.length > 0 && entry.lines[entry.lines.length - 1].trim() === "") {
      entry.lines.pop();
    }
    if (entry.lines.length > 0) entry.lines.push("");
    entry.lines.push(...cleaned);
    return next;
  }
  return doc;
}
