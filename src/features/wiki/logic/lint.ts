/**
 * Wiki 体检：检测断链、缺标题、重复标题、空页面、标签、属性链接、
 * 孤儿页与中文加粗失效（CommonMark flanking）。
 * 纯函数，输入是页面路径与内容，不读文件系统。
 */
import { normalizeVaultPath } from "./paths";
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

/** 把围栏代码块 / 行内代码替换成等长空格（保留换行与偏移），避免误报代码里的链接 / ** */
function maskCode(content: string): string {
  const chars = content.split("");
  const blank = (start: number, end: number): void => {
    for (let index = Math.max(0, start); index < Math.min(chars.length, end); index += 1) {
      if (chars[index] !== "\n" && chars[index] !== "\r") chars[index] = " ";
    }
  };

  let fence: { char: string; length: number; start: number } | null = null;
  let offset = 0;
  for (const line of content.split("\n")) {
    const lineStart = offset;
    offset += line.length + 1;
    if (!fence) {
      const open = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (open) fence = { char: open[1][0], length: open[1].length, start: lineStart };
    } else {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        blank(fence.start, offset);
        fence = null;
      }
    }
  }
  if (fence) blank(fence.start, chars.length);

  // 行内代码：等长反引号串配对（只在围栏已屏蔽后的文本上找，避免把围栏反引号当行内代码）
  const current = chars.join("");
  const runs: { start: number; length: number }[] = [];
  const re = /`+/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(current))) {
    runs.push({ start: match.index, length: match[0].length });
  }
  let index = 0;
  while (index < runs.length) {
    const opener = runs[index];
    let closer = index + 1;
    while (closer < runs.length && runs[closer].length !== opener.length) closer += 1;
    if (closer < runs.length) {
      blank(opener.start, runs[closer].start + runs[closer].length);
      index = closer + 1;
    } else {
      index += 1;
    }
  }
  return chars.join("");
}

function linkTargets(masked: string): string[] {
  const targets: string[] = [];
  LINK_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LINK_PATTERN.exec(masked)) !== null) {
    const raw = match[1].split("|")[0];
    const target = raw.split("#")[0].trim();
    if (target) targets.push(target);
  }
  return targets;
}

function candidateKeys(path: string): string[] {
  const normalized = normalizeVaultPath(path).toLowerCase();
  const withoutExt = normalized.replace(/\.md$/, "");
  const base = withoutExt.split("/").pop() ?? withoutExt;
  return [normalized, withoutExt, base];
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
    for (const key of candidateKeys(page.path)) {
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

  for (const { path, content, parsed, masked } of info) {
    const body = parsed.body;
    if (!body.trim()) {
      issues.push({ kind: "empty-page", path, detail: "页面内容为空" });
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

    for (const target of linkTargets(masked)) {
      // 附件/图片链接不参与页面断链检查
      if (FILE_EXTENSION.test(target) && !target.toLowerCase().endsWith(".md")) continue;
      const key = normalizeVaultPath(target).toLowerCase().replace(/\.md$/, "");
      if (!lookup.has(key)) {
        issues.push({ kind: "broken-link", path, detail: `链接目标不存在：[[${target}]]` });
        continue;
      }
      const resolved = pathByKey.get(key);
      if (resolved && resolved !== path) inbound.add(resolved);
    }

    issues.push(...cjkBoldIssues(masked, path));
  }

  // 孤儿页：没有任何其他页面链接到它。只有一页时不报（无页可链）
  if (info.length > 1) {
    for (const { path, parsed } of info) {
      if (!parsed.body.trim()) continue;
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

export function formatLintReport(issues: LintIssue[]): string {
  if (issues.length === 0) {
    return "Wiki 体检通过：未发现断链、缺标题、重复标题、空页面、标签、属性链接、孤儿页或加粗失效问题。";
  }
  const lines = [`Wiki 体检：共 ${issues.length} 个问题`, ""];
  for (const issue of issues) {
    lines.push(`- [${issue.kind}] ${issue.path}：${issue.detail}`);
  }
  return lines.join("\n");
}
