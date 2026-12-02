/**
 * Wiki 的 Vault 读写实现（桌面 / 移动通用，走 adapter）。
 *
 * 纯逻辑在 src/wiki/ 下，这里只负责把文件系统接口接到 Obsidian Vault。
 */
import { App } from "obsidian";
import { initWiki, type WikiIO, type WikiInitResult } from "../logic/scaffold";
import { renderIndex } from "../logic/indexgen";
import { appendLogContent, formatLogEntry, type WikiLogKind } from "../logic/log";
import { lintWiki, formatLintReport, type LintIssue } from "../logic/lint";
import {
  WIKI_INDEX_FILE,
  WIKI_LOG_FILE,
  WIKI_TODO_FILE,
  joinVaultPath,
  normalizeVaultPath,
  titleFromPath,
  wikiDir,
} from "../logic/paths";

export interface WikiPage {
  path: string;
  title: string;
  content: string;
}

/** `<wikiRoot>/wiki` 下的所有 Markdown 页面 */
export class WikiService {
  constructor(
    private readonly app: App,
    private readonly getRoot: () => string,
  ) {}

  root(): string {
    return normalizeVaultPath(this.getRoot()) || "LLM Wiki";
  }

  private io(): WikiIO {
    const adapter = this.app.vault.adapter;
    return {
      exists: (path) => adapter.exists(path),
      mkdir: (path) => adapter.mkdir(path),
      write: (path, data) => adapter.write(path, data),
      read: (path) => adapter.read(path),
    };
  }

  async ensure(): Promise<WikiInitResult> {
    return initWiki(this.io(), this.root());
  }

  async listPages(): Promise<WikiPage[]> {
    const base = wikiDir(this.root(), "wiki");
    const files = await this.listMarkdown(base, 0);
    const pages: WikiPage[] = [];
    for (const path of files) {
      try {
        const content = await this.app.vault.adapter.read(path);
        pages.push({ path, title: detectTitle(path, content), content });
      } catch (error) {
        console.warn("[obplugin] 读取 Wiki 页面失败", path, error);
      }
    }
    return pages.sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
  }

  /** 写入页面并重建索引 */
  async writePages(pages: { path: string; title: string; content: string }[]): Promise<void> {
    for (const page of pages) {
      await this.ensureParent(page.path);
      await this.app.vault.adapter.write(page.path, page.content);
    }
    await this.refreshIndex();
  }

  async refreshIndex(): Promise<void> {
    const pages = await this.listPages();
    const content = renderIndex(
      pages.map((page) => ({ path: page.path, title: page.title })),
      Date.now(),
      wikiDir(this.root(), "wiki"),
    );
    const index = joinVaultPath(this.root(), WIKI_INDEX_FILE);
    await this.ensureParent(index);
    await this.app.vault.adapter.write(index, content);
  }

  async lint(): Promise<{ issues: LintIssue[]; report: string }> {
    const pages = await this.listPages();
    const issues = lintWiki(pages.map((page) => ({ path: page.path, content: page.content })));
    return { issues, report: formatLintReport(issues) };
  }

  async appendLog(kind: WikiLogKind, message: string): Promise<void> {
    const path = joinVaultPath(this.root(), WIKI_LOG_FILE);
    let existing: string | null = null;
    try {
      if (await this.app.vault.adapter.exists(path)) {
        existing = await this.app.vault.adapter.read(path);
      }
    } catch {
      existing = null;
    }
    const content = appendLogContent(existing, formatLogEntry(kind, message, Date.now()));
    await this.ensureParent(path);
    await this.app.vault.adapter.write(path, content);
  }

  async readTodo(): Promise<string | null> {
    const path = joinVaultPath(this.root(), WIKI_TODO_FILE);
    try {
      return (await this.app.vault.adapter.exists(path))
        ? await this.app.vault.adapter.read(path)
        : null;
    } catch {
      return null;
    }
  }

  async writeTodo(content: string): Promise<void> {
    const path = joinVaultPath(this.root(), WIKI_TODO_FILE);
    await this.ensureParent(path);
    await this.app.vault.adapter.write(path, content);
  }

  private async listMarkdown(path: string, depth: number): Promise<string[]> {
    if (depth > 8) return [];
    const adapter = this.app.vault.adapter;
    let listing: { files: string[]; folders: string[] };
    try {
      listing = await adapter.list(path);
    } catch {
      return [];
    }
    const result = listing.files.filter((file) => file.toLowerCase().endsWith(".md"));
    for (const folder of listing.folders) {
      result.push(...(await this.listMarkdown(folder, depth + 1)));
    }
    return result;
  }

  private async ensureParent(path: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    const segments = normalizeVaultPath(path).split("/");
    segments.pop();
    let current = "";
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      if (!(await adapter.exists(current))) await adapter.mkdir(current);
    }
  }
}

function detectTitle(path: string, content: string): string {
  const match = content.match(/^\s*#\s+(.+?)\s*$/m);
  return match ? match[1].trim() : titleFromPath(path);
}
