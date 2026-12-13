/**
 * 【标题锚点层】
 *
 * 导出时给标题分配稳定 id，并登记「标题文字 → id」，供 `[[笔记#标题]]` / `[[#标题]]`
 * 在 HTML / EPUB 里跳转。规则参考 obsidian-webpage-export：
 * - 默认用标题文字生成可读 id（空格 → `_`，去掉标点，保留中英文数字与 `-`/`_`）；
 * - 同名标题按出现顺序追加 `_1`、`_2`，避免 id 冲突；
 * - 传 `prefix` 时退化为顺序 id（`ch1-h1`），供 EPUB 等不需要漂亮锚点的场景使用。
 *
 * 纯逻辑、不依赖 obsidian / DOM，可直接单测。
 */
import type { Root } from "mdast";

export interface HeadingAnchorPlan {
  /** 按文档顺序排列的标题 id */
  ids: string[];
  /** 标题纯文本（按文档顺序） */
  labels: string[];
  /** 标题文字 → id（同名取第一次出现，与 Obsidian 的跳转行为一致） */
  byText: Map<string, string>;
}

export interface HeadingAnchorOptions {
  /** 顺序 id 前缀，如 `ch1` → `ch1-h1`；不传则用标题文字生成可读 id */
  prefix?: string;
}

/** 标题链接的查找键：折叠空白、忽略大小写（`[[# 标题 ]]` 也能命中） */
export function headingAnchorKey(text: string): string {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** 标题文字 → 可读锚点：保留中英文数字，空格变下划线，其余标点丢掉 */
export function slugifyHeading(text: string): string {
  const base = String(text ?? "")
    .replace(/[\s\u3000]+/g, "_")
    .replace(/[^\p{L}\p{N}_-]+/gu, "")
    .replace(/_{2,}/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "");
  return base || "section";
}

/** 收集全文标题（跳过脚注定义：它们的标题在文末才渲染，顺序对不上） */
function collectHeadings(
  node: { type?: string; depth?: number; value?: unknown; children?: unknown[] },
  out: string[],
): void {
  if (node.type === "heading") {
    out.push(inlineText(node.children ?? []));
    return;
  }
  if (node.type === "footnoteDefinition") return;
  for (const child of node.children ?? []) {
    if (child && typeof child === "object") {
      collectHeadings(child as { type?: string; children?: unknown[] }, out);
    }
  }
}

/** 行内节点 → 纯文本（链接取文字、行内代码取值、HTML 去标签） */
function inlineText(nodes: unknown[]): string {
  let text = "";
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const typed = node as {
      type?: string;
      value?: unknown;
      alt?: unknown;
      children?: unknown[];
      identifier?: unknown;
      label?: unknown;
    };
    switch (typed.type) {
      case "text":
      case "inlineCode":
        text += String(typed.value ?? "");
        break;
      case "html":
        text += String(typed.value ?? "").replace(/<[^>]*>/g, "");
        break;
      case "image":
        text += String(typed.alt ?? "");
        break;
      case "wikiImage":
        text += String(typed.alt ?? "");
        break;
      case "break":
        text += " ";
        break;
      case "footnoteReference":
        text += String(typed.label ?? typed.identifier ?? "");
        break;
      default:
        if (Array.isArray(typed.children)) text += inlineText(typed.children);
        break;
    }
  }
  // 强调 / 高亮标记不参与锚点，避免 `## **标题**` 生成带星号的 id
  return text.replace(/[*_~`=]+/g, "").replace(/\s+/g, " ").trim();
}

/** 为一篇文档生成标题锚点计划；标题顺序与 walkBlocks 的渲染顺序一致 */
export function buildHeadingAnchors(
  tree: Root,
  options: HeadingAnchorOptions = {},
): HeadingAnchorPlan {
  const labels: string[] = [];
  collectHeadings(tree as unknown as { type?: string; children?: unknown[] }, labels);

  const ids: string[] = [];
  const byText = new Map<string, string>();
  const used = new Map<string, number>();

  labels.forEach((label, index) => {
    let id: string;
    if (options.prefix) {
      id = `${options.prefix}-h${index + 1}`;
    } else {
      const base = slugifyHeading(label);
      const seen = used.get(base) ?? 0;
      used.set(base, seen + 1);
      id = seen === 0 ? base : `${base}_${seen}`;
    }
    ids.push(id);
    const key = headingAnchorKey(label);
    if (!byText.has(key)) byText.set(key, id);
  });

  return { ids, labels, byText };
}
