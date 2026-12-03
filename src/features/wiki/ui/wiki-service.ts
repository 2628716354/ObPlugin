/**
 * Wiki 的 Vault 读写实现（桌面 / 移动通用，走 adapter）。
 *
 * 纯逻辑在 src/wiki/ 下，这里只负责把文件系统接口接到 Obsidian Vault。
 */
import { App, TFile } from "obsidian";
import { initWiki, type WikiIO, type WikiInitResult } from "../logic/scaffold";
import { renderIndex } from "../logic/indexgen";
import { appendLogContent, formatLogEntry, type WikiLogKind } from "../logic/log";
import { lintWiki, formatLintReport, type LintIssue } from "../logic/lint";
import {
  WIKI_DIRS,
  WIKI_INDEX_FILE,
  WIKI_LOG_FILE,
  WIKI_TAGS_FILE,
  WIKI_TODO_FILE,
  isUnder,
  joinVaultPath,
  legacyArchivePath,
  normalizeVaultPath,
  titleFromPath,
  wikiDir,
} from "../logic/paths";
import {
  listAllTags,
  normalizeTags,
  parseFrontmatterTags,
  renderTagIndex,
  setTags,
} from "../logic/tags";

export interface WikiPage {
  path: string;
  title: string;
  /** 完整文件内容（含 frontmatter） */
  content: string;
  /** 去掉 frontmatter 后的正文 */
  body: string;
  tags: string[];
}

/** `<wikiRoot>/wiki` 下的所有 Markdown 页面 */
export class WikiService {
  constructor(
    private readonly app: App,
    private readonly getRoot: () => string,
  ) {}

  root(): string {
    return normalizeVaultPath(this.getRoot());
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
    return initWiki(this.io(), this.root(), Date.now(), Object.values(WIKI_DIRS));
  }

  /** `<wikiRoot>/raw` 下所有 Markdown 素材（含子目录），按路径排序 */
  listRawNotes(): TFile[] {
    const base = wikiDir(this.root(), "raw");
    return this.app.vault
      .getFiles()
      .filter((file) => file.extension.toLowerCase() === "md" && isUnder(base, file.path))
      .sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
  }

  /**
   * 把处理完的素材移到 `legacy/YYYY-MM/`，保留原文件名；重名自动加 -1。
   * 返回移动后的 Vault 路径。
   */
  async moveToLegacy(file: TFile, at: number = Date.now()): Promise<string> {
    const target = legacyArchivePath(this.root(), file.path, at);
    await this.ensureParent(target);

    const ext = target.toLowerCase().endsWith(".md") ? ".md" : "";
    const stem = ext ? target.slice(0, -ext.length) : target;
    let path = target;
    let index = 1;
    while (await this.app.vault.adapter.exists(path)) {
      path = `${stem}-${index}${ext}`;
      index += 1;
    }
    await this.app.vault.rename(file, path);
    return path;
  }

  async listPages(): Promise<WikiPage[]> {
    const base = wikiDir(this.root(), "wiki");
    const files = await this.listMarkdown(base, 0);
    const pages: WikiPage[] = [];
    for (const path of files) {
      try {
        const content = await this.app.vault.adapter.read(path);
        const parsed = parseFrontmatterTags(content);
        pages.push({
          path,
          title: detectTitle(path, parsed.body),
          content,
          body: parsed.body,
          tags: parsed.tags,
        });
      } catch (error) {
        console.warn("[obplugin] 读取 Wiki 页面失败", path, error);
      }
    }
    return pages.sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
  }

  /** 页面快照（路径 → 完整内容），供 ingest 前后对比与 Git 回滚记录 */
  async snapshotPages(): Promise<Record<string, string>> {
    const pages = await this.listPages();
    const map: Record<string, string> = {};
    for (const page of pages) map[page.path] = page.content;
    return map;
  }

  /** 写入页面；refresh 为 false 时由调用方在批量结束后统一重建索引 */
  async writePages(
    pages: { path: string; title: string; content: string; tags?: string[] }[],
    refresh = true,
  ): Promise<void> {
    for (const page of pages) {
      const content =
        page.tags && page.tags.length > 0 ? setTags(page.content, page.tags) : page.content;
      await this.ensureParent(page.path);
      await this.app.vault.adapter.write(page.path, content);
    }
    if (refresh) await this.refreshIndex();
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

    const tagIndex = renderTagIndex(pages, Date.now());
    const tags = joinVaultPath(this.root(), WIKI_TAGS_FILE);
    await this.ensureParent(tags);
    await this.app.vault.adapter.write(tags, tagIndex);
  }

  /** 所有已用标签（去重、排序），供 ingest 提示词复用 */
  async listTags(): Promise<string[]> {
    return listAllTags(await this.listPages());
  }

  /**
   * 批量改写标签（重命名 / 删除），只写入有变化的页面。
   * 返回被修改的页面数；有变化时重建索引与 tags.md。
   */
  async rewriteTags(transform: (tags: string[]) => string[]): Promise<number> {
    const pages = await this.listPages();
    let changed = 0;
    for (const page of pages) {
      const next = normalizeTags(transform(page.tags), Number.MAX_SAFE_INTEGER);
      const same =
        next.length === page.tags.length && next.every((tag, index) => tag === page.tags[index]);
      if (same) continue;
      await this.ensureParent(page.path);
      await this.app.vault.adapter.write(page.path, setTags(page.content, next));
      changed += 1;
    }
    if (changed > 0) await this.refreshIndex();
    return changed;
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
