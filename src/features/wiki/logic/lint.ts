/**
 * Wiki 体检：检测断链、缺标题、重复标题、空页面、标签、属性链接、
 * 孤儿页与中文加粗失效（CommonMark flanking）。
 * 纯函数，输入是页面路径与内容，不读文件系统。
 */
import { maskCode } from "../../../core/markdown";
import {
  fixLegacySharpLinkTarget,
  hasUnsafeWikiPathChars,
  linkLookupKeys,
  normalizeVaultPath,
  sanitizeWikiPathSegment,
} from "./paths";
import { findFrontmatterLinks, parseFrontmatterTags } from "./tags";

export interface LintPage {
  path: string;
  content: string;
}

export type LintIssueKind =
  | "broken-link"
  | "missing-title"
  | "duplicate-title"
  | "empty-page"
  | "invalid-path"
  | "invalid-tag"
  | "duplicate-tag"
  | "frontmatter-link"
  | "orphan-page"
  | "cjk-bold";

export interface LintIssue {
  kind: LintIssueKind;
  path: string;
  detail: string;
  /** frontmatter-link：出问题的属性名 */
  key?: string;
}

const LINK_PATTERN = /!?\[\[([^\]]+)\]\]/g;
const FILE_EXTENSION = /\.[A-Za-z0-9]{1,8}$/;
/** CommonMark 0.31 标点口径 = Unicode P（标点）+ S（符号，含 ¥ → ★ emoji 等） */
const PUNCTUATION = /[\p{P}\p{S}]/u;
const WHITESPACE = /\s/u;
const PARAGRAPH_SEP = /\r?\n[ \t]*\r?\n/g;

function firstHeading(content: string): string | null {
  const match = content.match(/^\s*#\s+(.+?)\s*$/m);
  return match ? match[1].trim() : null;
}

/** 正文是否除标题行外还有内容（只有 `# 标题` 的占位页也算空文档） */
export function hasBodyContent(body: string): boolean {
  return body.split(/\r?\n/).some((line) => {
    const trimmed = line.trim();
    return trimmed !== "" && !/^#{1,6}\s/.test(trimmed);
  });
}

interface LinkTarget {
  /** `|` 之前的完整目标（保留 `#`，旧文件名链接靠它识别） */
  raw: string;
  /** Obsidian 实际解析的页面部分：`#` 之前 */
  pagePart: string;
}

function linkTargets(masked: string): LinkTarget[] {
  const targets: LinkTarget[] = [];
  LINK_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LINK_PATTERN.exec(masked)) !== null) {
    const raw = match[1].split("|")[0].trim();
    const pagePart = raw.split("#")[0].trim();
    if (raw) targets.push({ raw, pagePart });
  }
  return targets;
}

/** 按 Unicode 码点取相邻字符（emoji 是代理对，按 UTF-16 码元取会拿错） */
function charBefore(text: string, index: number): string {
  if (index <= 0) return "";
  const low = text.charCodeAt(index - 1);
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(index - 2, index);
  }
  return text[index - 1];
}

function charAt(text: string, index: number): string {
  if (index < 0 || index >= text.length) return "";
  const high = text.charCodeAt(index);
  if (high >= 0xd800 && high <= 0xdbff && index + 1 < text.length) {
    const low = text.charCodeAt(index + 1);
    if (low >= 0xdc00 && low <= 0xdfff) return text.slice(index, index + 2);
  }
  return text[index];
}

const isWhitespaceChar = (ch: string): boolean => ch === "" || WHITESPACE.test(ch);
const isPunctuationChar = (ch: string): boolean => ch !== "" && PUNCTUATION.test(ch);
const isTextChar = (ch: string): boolean =>
  ch !== "" && !WHITESPACE.test(ch) && !PUNCTUATION.test(ch);

interface DelimiterRun {
  start: number;
  end: number;
  canOpen: boolean;
  canClose: boolean;
  matched: boolean;
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

/** 段落级 ** 定界符栈模拟：返回该段每个可参与配对的 ** 及其配平状态 */
function simulateDelimiters(paragraph: string): DelimiterRun[] {
  const runs: DelimiterRun[] = [];
  const re = /\*+/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(paragraph))) {
    // 三连及以上星号（粗斜体 / 更长星串）与单个 * 不参与，保守跳过
    if (match[0].length !== 2) continue;
    const start = match.index;
    if (isEscaped(paragraph, start)) continue;
    const before = charBefore(paragraph, start);
    const after = charAt(paragraph, start + 2);
    const beforeWs = isWhitespaceChar(before);
    const afterWs = isWhitespaceChar(after);
    const beforePunct = isPunctuationChar(before);
    const afterPunct = isPunctuationChar(after);
    runs.push({
      start,
      end: start + 2,
      // CommonMark：* 定界符没有 _ 的额外词内限制
      canOpen: !afterWs && (!afterPunct || beforeWs || beforePunct),
      canClose: !beforeWs && (!beforePunct || afterWs || afterPunct),
      matched: false,
    });
  }
  const stack: DelimiterRun[] = [];
  for (const run of runs) {
    if (run.canClose && stack.length > 0) {
      const opener = stack.pop();
      if (opener) opener.matched = true;
      run.matched = true;
    } else if (run.canOpen) {
      stack.push(run);
    }
  }
  return runs;
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index += 1) {
    if (text[index] === "\n") line += 1;
  }
  return line;
}

/**
 * 中文加粗失效检查：`**` 一侧贴标点、另一侧紧贴汉字时，CommonMark 判定
 * 无法开启 / 闭合（如 `**生态位（萝卜坑）**的分配`、`甲**「重点」**乙`），
 * `**` 按字面渲染。只报告确实残留的相邻未配平对，宁缺毋滥。
 */
function cjkBoldIssues(masked: string, path: string): LintIssue[] {
  const issues: LintIssue[] = [];
  const ranges: { start: number; end: number }[] = [];
  let start = 0;
  PARAGRAPH_SEP.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PARAGRAPH_SEP.exec(masked))) {
    ranges.push({ start, end: match.index });
    start = match.index + match[0].length;
  }
  ranges.push({ start, end: masked.length });

  for (const range of ranges) {
    const paragraph = masked.slice(range.start, range.end);
    if (!paragraph.includes("**")) continue;
    const unmatched = simulateDelimiters(paragraph).filter((run) => !run.matched);
    for (let index = 0; index + 1 < unmatched.length; index += 2) {
      const opener = unmatched[index];
      const closer = unmatched[index + 1];
      const inner = paragraph.slice(opener.end, closer.start);
      if (!inner.trim()) continue;
      const prev = charBefore(paragraph, opener.start);
      const next = charAt(paragraph, closer.end);
      const openFail = isPunctuationChar(charAt(inner, 0)) && isTextChar(prev);
      const closeFail = isPunctuationChar(charBefore(inner, inner.length)) && isTextChar(next);
      if (!openFail && !closeFail) continue;

      const pair = paragraph
        .slice(opener.start, closer.end)
        .replace(/\r?\n/g, " ")
        .slice(0, 80);
      const line = lineAt(masked, range.start + opener.start);
      const hint =
        openFail && closeFail
          ? "两侧 ** 都紧贴标点与文字"
          : openFail
            ? "开启 ** 后紧跟标点、前面是文字"
            : "闭合 ** 前紧跟标点、后面是文字";
      const fix =
        openFail && closeFail
          ? "调整语序让 ** 首尾紧贴文字，或在标点一侧补半角空格"
          : openFail
            ? "调整语序，或在开启 ** 前补半角空格"
            : "调整语序，或在闭合 ** 后补半角空格";
      issues.push({
        kind: "cjk-bold",
        path,
        detail: `第 ${line} 行加粗可能失效（${hint}）：${pair}；${fix}`,
      });
    }
  }
  return issues;
}

export function lintWiki(pages: LintPage[]): LintIssue[] {
  const issues: LintIssue[] = [];

  const lookup = new Set<string>();
  const pathByKey = new Map<string, string>();
  for (const page of pages) {
    const normalized = normalizeVaultPath(page.path);
    for (const key of linkLookupKeys(page.path)) {
      lookup.add(key);
      if (!pathByKey.has(key)) pathByKey.set(key, normalized);
    }
  }

  const titles = new Map<string, string[]>();
  const inbound = new Set<string>();
  const info = pages.map((page) => {
    const path = normalizeVaultPath(page.path);
    const parsed = parseFrontmatterTags(page.content);
    return { path, content: page.content, parsed, masked: maskCode(parsed.body) };
  });
  // 只有标题 / 全空的占位页：链接落到它上面的标题锚点不算有效链接
  const emptyPaths = new Set(
    info.filter((item) => !hasBodyContent(item.parsed.body)).map((item) => item.path),
  );

  for (const { path, content, parsed, masked } of info) {
    const body = parsed.body;
    if (!body.trim()) {
      issues.push({ kind: "empty-page", path, detail: "页面内容为空" });
    } else if (!hasBodyContent(body)) {
      issues.push({ kind: "empty-page", path, detail: "页面只有标题，没有正文" });
    }

    const fileName = path.split("/").pop() ?? "";
    if (hasUnsafeWikiPathChars(fileName)) {
      const safeName = sanitizeWikiPathSegment(fileName);
      issues.push({
        kind: "invalid-path",
        path,
        detail: `文件名含 Obsidian 链接特殊字符（如 # 会被当成标题分隔符，[[.../C#笔记]] 会解析成 C 页面的标题块）；建议改为「${safeName}」`,
      });
    }

    const heading = firstHeading(body);
    if (!heading) {
      issues.push({ kind: "missing-title", path, detail: "缺少一级标题（# 标题）" });
    } else {
      const key = heading.toLowerCase();
      const list = titles.get(key) ?? [];
      list.push(path);
      titles.set(key, list);
    }

    for (const item of parsed.invalid) {
      issues.push({
        kind: "invalid-tag",
        path,
        detail: `标签写法不规范「${item.raw}」：${item.reason}`,
      });
    }
    for (const tag of parsed.duplicates) {
      issues.push({ kind: "duplicate-tag", path, detail: `标签重复：${tag}` });
    }

    const seenLinks = new Set<string>();
    for (const link of findFrontmatterLinks(content)) {
      const id = `${link.key}:${link.target}`;
      if (seenLinks.has(id)) continue;
      seenLinks.add(id);
      issues.push({
        kind: "frontmatter-link",
        path,
        key: link.key,
        detail: `属性 ${link.key} 含 wiki 链接「${link.target}」，会在关系图谱里生成孤立节点`,
      });
    }

    for (const link of linkTargets(masked)) {
      const { raw, pagePart } = link;
      // 附件/图片链接不参与页面断链检查
      if (FILE_EXTENSION.test(pagePart) && !pagePart.toLowerCase().endsWith(".md")) continue;
      const key = normalizeVaultPath(pagePart).toLowerCase().replace(/\.md$/, "");
      const resolved = lookup.has(key) ? pathByKey.get(key) : undefined;
      if (!resolved) {
        let detail = `链接目标不存在：[[${raw}]]`;
        if (raw.includes("#")) {
          const hint = fixLegacySharpLinkTarget(raw, lookup);
          detail += hint
            ? `（文件名里的 # 会被当成标题分隔符，应改为 [[${hint}]]）`
            : "（# 会被当成标题分隔符；若 # 本属于文件名，请改名或在链接里把 # 改成 Sharp）";
        }
        issues.push({ kind: "broken-link", path, detail });
        continue;
      }
      // `[[C#笔记]]` 会被 Obsidian 当成 C 页的「笔记」标题；C 若只是点断链自动建的空占位页，
      // 不能当成有效链接，否则会掩盖遗留的 # 断链
      if (raw.includes("#") && emptyPaths.has(resolved)) {
        issues.push({
          kind: "broken-link",
          path,
          detail: `链接目标不存在：[[${raw}]]（# 之后被当成标题，而目标页 ${resolved} 没有正文）`,
        });
        continue;
      }
      if (resolved !== path) inbound.add(resolved);
    }

    issues.push(...cjkBoldIssues(masked, path));
  }

  // 孤儿页：没有任何其他页面链接到它。只有一页时不报（无页可链）
  if (info.length > 1) {
    for (const { path, parsed } of info) {
      if (!hasBodyContent(parsed.body)) continue;
      if (inbound.has(path)) continue;
      issues.push({
        kind: "orphan-page",
        path,
        detail: "没有其他页面链接到它（可在相关页面补 [[链接]]，或并入其他页面）",
      });
    }
  }

  for (const [title, paths] of titles) {
    if (paths.length > 1) {
      for (const path of paths) {
        issues.push({
          kind: "duplicate-title",
          path,
          detail: `标题「${title}」被 ${paths.length} 个页面使用`,
        });
      }
    }
  }

  return issues;
}

/**
 * 删除前的安全闸：还有页面（正文或属性）指向待删除页面时，跳过删除并返回 blocked。
 * 防止 AI 改写批次失败 / 输出被截断时「页面删了、指向它的链接还在」，留下永久断链。
 */
export function guardLintDeletes(
  deletePaths: readonly string[],
  pages: readonly LintPage[],
): { keep: string[]; blocked: string[] } {
  if (deletePaths.length === 0) return { keep: [], blocked: [] };
  const deleteSet = new Set(deletePaths.map((path) => normalizeVaultPath(path)));
  const keyToDelete = new Map<string, Set<string>>();
  for (const path of deletePaths) {
    const full = normalizeVaultPath(path);
    for (const key of linkLookupKeys(full)) {
      const set = keyToDelete.get(key) ?? new Set<string>();
      set.add(full);
      keyToDelete.set(key, set);
    }
  }

  const referenced = new Set<string>();
  const mark = (value: string): void => {
    const normalized = normalizeVaultPath(value);
    if (!normalized) return;
    for (const key of linkLookupKeys(normalized)) {
      for (const path of keyToDelete.get(key) ?? []) referenced.add(path);
    }
  };

  for (const page of pages) {
    if (deleteSet.has(normalizeVaultPath(page.path))) continue;
    const parsed = parseFrontmatterTags(page.content);
    const masked = maskCode(parsed.body);
    for (const link of linkTargets(masked)) {
      mark(link.raw);
      mark(link.pagePart);
      // 遗留 `#` 文件名链接即使目标已改成干净名，也仍指向被删页面
      mark(link.raw.replace(/#/g, "Sharp"));
    }
    for (const link of findFrontmatterLinks(page.content)) {
      mark(link.target);
      const rawInner = link.raw.replace(/^!?\[\[|\]\]$/g, "");
      mark(rawInner);
    }
  }

  const blocked: string[] = [];
  const keep: string[] = [];
  for (const path of deletePaths) {
    if (referenced.has(normalizeVaultPath(path))) blocked.push(path);
    else keep.push(path);
  }
  return { keep, blocked };
}

export function formatLintReport(issues: LintIssue[]): string {
  if (issues.length === 0) {
    return "Wiki 体检通过：未发现断链、缺标题、重复标题、空页面、文件名非法、标签、属性链接、孤儿页或加粗失效问题。";
  }
  const lines = [`Wiki 体检：共 ${issues.length} 个问题`, ""];
  for (const issue of issues) {
    lines.push(`- [${issue.kind}] ${issue.path}：${issue.detail}`);
  }
  return lines.join("\n");
}
