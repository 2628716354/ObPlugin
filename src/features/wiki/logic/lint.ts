/**
 * Wiki 体检：检测断链、缺标题、重复标题、空页面与标签问题。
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
  | "frontmatter-link";

export interface LintIssue {
  kind: LintIssueKind;
  path: string;
  detail: string;
  /** frontmatter-link：出问题的属性名 */
  key?: string;
}

const LINK_PATTERN = /!?\[\[([^\]]+)\]\]/g;
const FILE_EXTENSION = /\.[A-Za-z0-9]{1,8}$/;

function firstHeading(content: string): string | null {
  const match = content.match(/^\s*#\s+(.+?)\s*$/m);
  return match ? match[1].trim() : null;
}

function linkTargets(content: string): string[] {
  const targets: string[] = [];
  let match: RegExpExecArray | null = LINK_PATTERN.exec(content);
  while (match !== null) {
    const raw = match[1].split("|")[0];
    const target = raw.split("#")[0].trim();
    if (target) targets.push(target);
    match = LINK_PATTERN.exec(content);
  }
  LINK_PATTERN.lastIndex = 0;
  return targets;
}

function candidateKeys(path: string): string[] {
  const normalized = normalizeVaultPath(path).toLowerCase();
  const withoutExt = normalized.replace(/\.md$/, "");
  const base = withoutExt.split("/").pop() ?? withoutExt;
  return [normalized, withoutExt, base];
}

export function lintWiki(pages: LintPage[]): LintIssue[] {
  const issues: LintIssue[] = [];

  const lookup = new Set<string>();
  for (const page of pages) {
    for (const key of candidateKeys(page.path)) lookup.add(key);
  }

  const titles = new Map<string, string[]>();

  for (const page of pages) {
    const path = normalizeVaultPath(page.path);
    // frontmatter 不是正文：标题、链接与空页检查只看 body
    const parsed = parseFrontmatterTags(page.content);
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
    for (const link of findFrontmatterLinks(page.content)) {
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

    for (const target of linkTargets(body)) {
      // 附件/图片链接不参与页面断链检查
      if (FILE_EXTENSION.test(target) && !target.toLowerCase().endsWith(".md")) continue;
      const key = normalizeVaultPath(target).toLowerCase().replace(/\.md$/, "");
      if (!lookup.has(key)) {
        issues.push({ kind: "broken-link", path, detail: `链接目标不存在：[[${target}]]` });
      }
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
    return "Wiki 体检通过：未发现断链、缺标题、重复标题、空页面、标签或属性链接问题。";
  }
  const lines = [`Wiki 体检：共 ${issues.length} 个问题`, ""];
  for (const issue of issues) {
    lines.push(`- [${issue.kind}] ${issue.path}：${issue.detail}`);
  }
  return lines.join("\n");
}
