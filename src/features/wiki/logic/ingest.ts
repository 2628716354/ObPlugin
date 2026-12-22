/**
 * Wiki ingest：解析 AI 返回的 JSON 并校验页面路径。
 *
 * AI 约定返回：
 * ```json
 * { "summary": "一句话总结", "pages": [{ "path": "wiki/主题/页面.md", "title": "页面", "content": "..." }] }
 * ```
 * 解析失败、路径越界、内容缺失都会抛出明确错误，由界面提示用户重试。
 */
import { excerpt, stripCodeFence } from "./json";
import {
  hasUnsafeWikiPathChars,
  normalizeVaultPath,
  normalizeWikiPagePath,
  rewriteWikiLinks,
  slugifyTitle,
  titleFromPath,
  wikiDir,
  wikiRenameLinkPairs,
} from "./paths";
import { normalizeTags } from "./tags";

export { stripCodeFence } from "./json";

export type IngestAction = "create" | "update" | "append";

export interface IngestPage {
  path: string;
  title: string;
  content: string;
  /** 模型生成的标签，已按规则规范化 */
  tags?: string[];
  /** 写入意图：新页面 / 覆盖已有页面 / 追加到已有页面；缺省按 create 处理 */
  action?: IngestAction;
}

export interface IngestResult {
  summary: string;
  pages: IngestPage[];
}

/**
 * 长笔记分段：优先按 1~6 级标题切分，再按字符预算合并；单节仍超预算时按空行段落硬切。
 * 目的是让每次请求只产出少量页面，避免 JSON 被输出 token 上限截断。
 */
export function splitIngestContent(content: string, maxChars = 5000): string[] {
  const text = content.trim();
  if (!text) return [""];
  if (maxChars <= 0 || text.length <= maxChars) return [text];

  const lines = text.split(/\r?\n/);
  const sections: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (/^#{1,6}\s/.test(line) && current.length > 0) {
      sections.push(current.join("\n"));
      current = [];
    }
    current.push(line);
  }
  if (current.length > 0) sections.push(current.join("\n"));

  const chunks: string[] = [];
  let buffer = "";
  const flush = (): void => {
    if (buffer.trim()) chunks.push(buffer.trim());
    buffer = "";
  };

  for (const section of sections) {
    if (section.length > maxChars) {
      flush();
      chunks.push(...splitLongSection(section, maxChars));
      continue;
    }
    if (buffer && buffer.length + 2 + section.length > maxChars) flush();
    buffer = buffer ? `${buffer}\n\n${section}` : section;
  }
  flush();

  return chunks.length > 0 ? chunks : [text];
}

/** 单个小标题下的内容仍超预算时，按空行分块、再按字符硬切 */
function splitLongSection(section: string, maxChars: number): string[] {
  const blocks = section.split(/\n{2,}/);
  const out: string[] = [];
  let buffer = "";

  for (const block of blocks) {
    if (block.length > maxChars) {
      if (buffer.trim()) out.push(buffer.trim());
      buffer = "";
      for (let i = 0; i < block.length; i += maxChars) {
        out.push(block.slice(i, i + maxChars));
      }
      continue;
    }
    if (buffer && buffer.length + 2 + block.length > maxChars) {
      out.push(buffer);
      buffer = "";
    }
    buffer = buffer ? `${buffer}\n\n${block}` : block;
  }
  if (buffer.trim()) out.push(buffer);
  return out;
}

/**
 * 合并多段解析出的页面：同一路径拼接正文（去掉重复的一级标题），标签取并集。
 */
export function mergeIngestPages(pages: IngestPage[]): IngestPage[] {
  const byPath = new Map<string, IngestPage>();

  for (const page of pages) {
    const existing = byPath.get(page.path);
    if (!existing) {
      byPath.set(page.path, { ...page, tags: [...(page.tags ?? [])] });
      continue;
    }
    const body = stripLeadingHeading(page.content).trim();
    const head = existing.content.trim();
    existing.content = head && body ? `${head}\n\n${body}` : head || body;
    existing.tags = Array.from(new Set([...(existing.tags ?? []), ...(page.tags ?? [])]));
    // 多段命中同一页面时，只要有覆盖/追加意图，按更强的 update 处理
    if (page.action === "update") existing.action = "update";
    else if (page.action === "append" && existing.action !== "update") existing.action = "append";
  }

  return [...byPath.values()];
}

function stripLeadingHeading(content: string): string {
  return content.replace(/^\s*#\s+.*(?:\r?\n)+/, "");
}

/** 只接受三种写入意图；缺省或非法值返回空对象（不写 action 字段，按 create 处理） */
function normalizeAction(value: unknown): { action?: IngestAction } {
  if (value === "create" || value === "update" || value === "append") return { action: value };
  return {};
}

/** 解析 AI 输出；结构不合法时抛错，并在消息里附带原文片段与可能原因 */
export function parseIngestResponse(raw: string): IngestResult {
  const text = stripCodeFence(raw);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // 末尾不是 } 通常意味着输出被 token 上限截断，单独提示，避免用户反复重试
    const truncated = !text.trimEnd().endsWith("}");
    const hint = truncated
      ? "\n可能原因：输出被截断（可在「高级设置」调大 maxTokens，或把素材拆小后再试）。"
      : "\n可能原因：AI 返回了 JSON 之外的说明文字，或用了不支持的格式。";
    throw new Error(
      `AI 返回内容不是合法 JSON，无法写入 Wiki。${hint}\n原文开头：\n${excerpt(raw)}`,
    );
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`AI 返回的 JSON 必须是对象。\n原文开头：\n${excerpt(raw)}`);
  }

  const record = data as Record<string, unknown>;
  const list = Array.isArray(record.pages) ? record.pages : [];
  if (list.length === 0) {
    throw new Error(`AI 未返回任何页面。\n原文开头：\n${excerpt(raw)}`);
  }

  const pages: IngestPage[] = [];
  for (const item of list) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const page = item as Record<string, unknown>;
    const title = typeof page.title === "string" ? page.title.trim() : "";
    const content = typeof page.content === "string" ? page.content : "";
    const rawPath = typeof page.path === "string" && page.path.trim()
      ? page.path.trim()
      : `${slugifyTitle(title)}.md`;
    pages.push({
      path: rawPath,
      title: title || titleFromPath(rawPath),
      content,
      tags: normalizeTags(page.tags, 20),
      ...normalizeAction(page.action),
    });
  }
  if (pages.length === 0) throw new Error("AI 返回的页面缺少有效字段");

  return {
    summary: typeof record.summary === "string" ? record.summary.trim() : "",
    pages,
  };
}

/** 把页面路径规整到 `<root>/wiki` 下；任一非法即抛错 */
export function validateIngestPages(
  root: string,
  pages: IngestPage[],
  maxTags = 5,
): IngestPage[] {
  const result: IngestPage[] = [];
  const seen = new Set<string>();
  const linkPairs: { from: string; to: string }[] = [];

  for (const page of pages) {
    const path = normalizeWikiPagePath(root, page.path);
    if (!path) throw new Error(`页面路径不合法：${page.path}`);
    if (seen.has(path)) throw new Error(`页面路径重复：${path}`);
    seen.add(path);
    // 路径含 # 等字符时会被规整成 CSharp…：同步改写其他页面里指向旧名的 [[链接]]
    if (hasUnsafeWikiPathChars(page.path)) {
      linkPairs.push(...wikiRenameLinkPairs(root, normalizeVaultPath(page.path), path));
    }
    result.push({
      path,
      title: page.title.trim() || titleFromPath(path),
      content: page.content,
      tags: normalizeTags(page.tags, maxTags),
      ...(page.action ? { action: page.action } : {}),
    });
  }
  if (linkPairs.length > 0) {
    for (const page of result) {
      page.content = rewriteWikiLinks(page.content, linkPairs);
    }
  }
  return result;
}

/** 页面快照：路径 → 完整文件内容，用于对比 ingest 前后写了哪些页面 */
export type PageSnapshot = Record<string, string>;

export interface PageSnapshotDiff {
  created: string[];
  updated: string[];
  deleted: string[];
}

/** 对比前后快照，返回新建 / 修改 / 删除的路径（已排序） */
export function diffPageSnapshots(before: PageSnapshot, after: PageSnapshot): PageSnapshotDiff {
  const created = Object.keys(after)
    .filter((path) => !(path in before))
    .sort();
  const updated = Object.keys(after)
    .filter((path) => path in before && before[path] !== after[path])
    .sort();
  const deleted = Object.keys(before)
    .filter((path) => !(path in after))
    .sort();
  return { created, updated, deleted };
}

export interface AgentIngestPromptOptions {
  /** wiki 根目录；空串表示 Vault 根目录 */
  root: string;
  /** 素材笔记的 Vault 相对路径 */
  notePath: string;
  tags: { enabled: boolean; max: number; existing: string[] };
  /** 已有页面清单（相对 wiki 目录），来自 buildPageCatalog */
  catalog?: string[];
}

/**
 * ACP 代理直写模式的任务提示：不把笔记正文塞进提示词，让代理自己读取素材、
 * 读取已有页面后直接增改 `<wikiRoot>/wiki` 下的文件。明确禁止删除与越界写入。
 */
export function buildAgentIngestPrompt(options: AgentIngestPromptOptions): string {
  const root = normalizeVaultPath(options.root);
  const wikiBase = wikiDir(options.root, "wiki") || "wiki";
  const rootLabel = root || "Vault 根目录";
  const catalog = options.catalog ?? [];
  const tagRule = options.tags.enabled
    ? [
        `6. 标签写在文件顶部 YAML frontmatter 的 tags 字段（不要写进正文），每页 2~${options.tags.max} 个；`,
        `   小写、不带 #，可用「主题/子主题」；优先复用已有标签：${
          options.tags.existing.length > 0
            ? options.tags.existing.slice(0, 40).join("、")
            : "（暂无，可新建）"
        }。`,
      ]
    : ["6. 不要写入标签（不生成 tags 字段）。"];

  return [
    "你正在维护一个 Obsidian 知识库的 LLM Wiki。请直接用文件工具完成整理，不要只在回复里给建议。",
    "",
    `- Wiki 根目录：${rootLabel}（Vault 相对路径：${root || "（Vault 根目录）"}）`,
    `- 页面目录：${wikiBase}/`,
    `- 本次素材：${options.notePath}`,
    "",
    "执行步骤：",
    `1. 读取素材笔记 \`${options.notePath}\`（相对 Vault 根目录）；需要时再读取 \`${wikiBase}/index.md\` 或已有页面。`,
    `2. 把素材拆解成主题页面，在 \`${wikiBase}/\` 下创建新文件或直接修改已有文件；同一主题合并到已有页面，不要重复建页。建页粒度：只有覆盖一个可复用主题、有独立信息量且以后会被其他笔记引用才新建；只在文中被零星提及的概念不建页，在相关页面一句话带过并加 [[链接]] 即可；建页前自问「删掉这一页会丢什么」，答不上来就并入相关页面。`,
    "3. 每个页面以 `# 标题` 开头，正文用 Markdown；页面之间用 [[相对路径|页面标题]] 互相链接：新页面必须链接到相关的已有页面，被链接的已有页面也要在正文里回补指向新页面的 [[链接]]。新内容与已有页面说法矛盾时，两边都标注 `> [!contradiction] 冲突点说明`，不要静默覆盖旧观点。",
    `4. 只允许修改 \`${wikiBase}/\` 下的 .md 文件。禁止删除任何文件，禁止改动该目录之外的文件（包括 raw/ 与 legacy/），禁止执行有破坏性的命令。`,
    "5. 页面路径相对页面目录，不要带 wiki 前缀，禁止使用 `..` 越界；页面文件名 / 目录名不得包含 `#`、`|`、`^`、`[`、`]` 等 Obsidian 链接特殊字符（如 `C#` 写成 `CSharp`），正文 [[链接]] 里的 `#` 只用于指向标题小节。",
    ...tagRule,
    "7. 完成后只回复一段简短总结：列出新建 / 更新的页面路径（相对 wiki 目录）。不要粘贴页面全文。",
    "",
    "已有 Wiki 页面（路径 | 标题 | 标签，相对页面目录）：",
    ...(catalog.length > 0 ? catalog : ["- （Wiki 中还没有页面）"]),
  ].join("\n");
}

/** ingest 时的打标签配置 */
export interface IngestTagOptions {
  enabled: boolean;
  max: number;
  /** 已有标签，提示模型优先复用 */
  existingTags: string[];
}

/** 直连 API 的 /ingest 任务提示：要求模型只输出约定结构的 JSON */
export function buildIngestPrompt(
  notePath: string,
  content: string,
  options: IngestTagOptions,
  part?: { index: number; total: number },
  catalog: string[] = [],
): string {
  const structure = options.enabled
    ? '2. 结构：{"summary":"一句话总结","pages":[{"path":"主题/页面.md","title":"页面标题","action":"create|update|append","tags":["标签1","标签2"],"content":"Markdown 正文"}]}'
    : '2. 结构：{"summary":"一句话总结","pages":[{"path":"主题/页面.md","title":"页面标题","action":"create|update|append","tags":[],"content":"Markdown 正文"}]}';
  const tagRule = options.enabled
    ? `7. tags 每页 2~${options.max} 个，简短、小写、不带 #，可用 主题/子主题；优先复用已有标签：${
        options.existingTags.length > 0 ? options.existingTags.slice(0, 40).join("、") : "（暂无）"
      }。`
    : "7. 不要生成标签，tags 固定为空数组。";

  const scope = part
    ? [
        `8. 本次只处理笔记的第 ${part.index}/${part.total} 段：只输出这一段涉及的页面，不要复述其他段落；最多 2 个页面，每页正文不超过 1500 字。`,
      ]
    : [];

  return [
    "你正在整理一个 Obsidian 知识库的 LLM Wiki。请把下面的笔记拆解成结构化的 Wiki 页面。",
    "",
    "输出要求（必须严格遵守）：",
    "1. 只输出一个 JSON 对象，不要输出解释文字或 Markdown 代码块以外的内容；",
    structure,
    '3. 每个页面都必须有以 "# " 开头的一级标题，正文使用 Markdown；',
    "4. path 使用相对路径（不要带 wiki 前缀，不要用 .. 越界），一个主题一个页面；文件名不得包含 #、|、^、[、] 等链接特殊字符（C# 写成 CSharp），[[链接]] 里的 # 只用于指向标题小节；",
    "5. 互相链接：新页面用 [[主题/页面|页面标题]] 链接相关的已有页面；被链接的已有页面也要回补指向新页面的 [[链接]]（用 update 返回合并后的全文，并在同一回复里输出新页面），不要留下孤儿页。",
    "5.1 矛盾标注：新内容与已有页面说法冲突时，两边都加引述块 `> [!contradiction] 冲突点说明`，不要静默覆盖或删掉旧观点。",
    "5.2 建页粒度：覆盖一个可复用主题、有独立信息量、以后会被其他笔记引用才单独建页；零星提及的概念不建页（在相关页一句话带过并加 [[链接]]）；已有相关页优先 update / append 合并，不造空洞占位页；建页前自问「删掉这一页会丢什么」，答不上来就并入相关页面。",
    "6. action 三选一：create=新页面；update=已有页面且返回合并后的完整正文；append=已有页面且只返回要追加的新内容。已有页面优先 update/append，不要重复创建。",
    tagRule,
    ...scope,
    "",
    "已有 Wiki 页面（路径 | 标题 | 标签）：",
    ...(catalog.length > 0 ? catalog : ["- （Wiki 中还没有页面）"]),
    "",
    `笔记路径：${notePath}${part ? `（第 ${part.index}/${part.total} 段）` : ""}`,
    "",
    "笔记内容：",
    content,
  ].join("\n");
}
