/**
 * Wiki 的 Vault 读写实现（桌面 / 移动通用，走 adapter）。
 *
 * 纯逻辑在 src/wiki/ 下，这里只负责把文件系统接口接到 Obsidian Vault。
 */
import { App, TFile } from "obsidian";
import { ensureParentFolder } from "../../../core/vault-fs";
import { initWiki, type WikiIO, type WikiInitResult } from "../logic/scaffold";
import type { WikiTopic } from "../logic/explore";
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
  rewriteLegacySharpLinks,
  rewriteWikiLinks,
  sanitizeWikiPagePath,
  titleFromPath,
  wikiDir,
  wikiRenameLinkPairs,
} from "../logic/paths";
import {
  listAllTags,
  parseFrontmatterTags,
  renderTagIndex,
  setTags,
  stripAuthorLinks,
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

  /** `<wikiRoot>/drafts` 下短篇的标题（文件名去 .md），供 `/explore` 随机选题避重 */
  async listDraftTitles(): Promise<string[]> {
    const base = wikiDir(this.root(), "drafts");
    const files = await this.listMarkdown(base, 0);
    return files.map(titleFromPath).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }

  /**
   * `<wikiRoot>/wiki` 下页面的标题与标签，供 `/explore` 随机选题时当出发点。
   * 走 metadataCache 取一级标题与 frontmatter 标签，不逐篇读文件——大 Wiki 也不会卡界面。
   */
  async listPageTopics(): Promise<WikiTopic[]> {
    const base = wikiDir(this.root(), "wiki");
    const paths = await this.listMarkdown(base, 0);
    const topics: WikiTopic[] = [];
    for (const path of paths) {
      const file = this.app.vault.getAbstractFileByPath(path);
      const cache = file instanceof TFile ? this.app.metadataCache.getFileCache(file) : null;
      const heading = cache?.headings?.find((item) => item.level === 1)?.heading?.trim();
      topics.push({
        title: heading || titleFromPath(path),
        tags: readCacheTags(cache?.frontmatter),
      });
    }
    return topics;
  }

  /** 校验短篇路径必须位于 `<wikiRoot>/drafts` 且以 .md 结尾 */
  private draftPath(raw: string): string | null {
    const path = normalizeVaultPath(raw);
    if (!path.toLowerCase().endsWith(".md")) return null;
    return isUnder(wikiDir(this.root(), "drafts"), path) ? path : null;
  }

  async draftExists(path: string): Promise<boolean> {
    const safe = this.draftPath(path);
    if (!safe) throw new Error("短篇路径不合法，必须位于 drafts 目录下");
    return await this.app.vault.adapter.exists(safe);
  }

  /** 文件不存在返回 null；读取失败原样抛错，避免把用户改过的内容当成空文件覆盖 */
  async readDraft(path: string): Promise<string | null> {
    const safe = this.draftPath(path);
    if (!safe) throw new Error("短篇路径不合法，必须位于 drafts 目录下");
    if (!(await this.app.vault.adapter.exists(safe))) return null;
    return await this.app.vault.adapter.read(safe);
  }

  async writeDraft(path: string, content: string): Promise<void> {
    const safe = this.draftPath(path);
    if (!safe) throw new Error("短篇路径不合法，必须位于 drafts 目录下");
    await this.ensureParent(safe);
    await this.app.vault.adapter.write(safe, content);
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

  /** 删除 `<wikiRoot>/wiki` 下指定的页面；返回实际删除数 */
  async deletePages(paths: string[]): Promise<number> {
    const base = wikiDir(this.root(), "wiki");
    let count = 0;
    for (const path of paths) {
      if (!isUnder(base, path) || !path.toLowerCase().endsWith(".md")) continue;
      if (!(await this.app.vault.adapter.exists(path))) continue;
      await this.app.vault.adapter.remove(path);
      count += 1;
    }
    return count;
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

  /** 一次读盘同时完成本地检查；返回 pages 供调用方复用，避免重复扫描整个 Wiki */
  async lint(pages?: WikiPage[]): Promise<{ issues: LintIssue[]; report: string; pages: WikiPage[] }> {
    const list = pages ?? (await this.listPages());
    const issues = lintWiki(list.map((page) => ({ path: page.path, content: page.content })));
    return { issues, report: formatLintReport(issues), pages: list };
  }

  /**
   * 确定性修复文件名里的 Obsidian 链接特殊字符（如 `C#笔记` → `CSharp笔记`）：
   * 重命名 `<wikiRoot>/wiki` 下的页面，并同步改写所有页面正文 wikilink 里的旧目标。
   * 同时修正历史遗留的 `#` 文件名链接（目标页已是 `CSharp…` 时改写链接）。
   * 重名时自动加 `-1` 避让；不覆盖已有文件。
   */
  async fixUnsafePagePaths(
    pages?: WikiPage[],
  ): Promise<{
    pages: WikiPage[];
    renames: { from: string; to: string }[];
    linkFixes: string[];
  }> {
    const list = pages ?? (await this.listPages());
    const adapter = this.app.vault.adapter;
    const planned: { page: WikiPage; to: string }[] = [];
    const taken = new Set(list.map((page) => page.path));

    for (const page of list) {
      const safe = sanitizeWikiPagePath(this.root(), page.path);
      if (!safe || safe === page.path) continue;
      const stem = safe.replace(/\.md$/i, "");
      let target = safe;
      let suffix = 1;
      while (taken.has(target) || (await adapter.exists(target))) {
        target = `${stem}-${suffix}.md`;
        suffix += 1;
      }
      taken.delete(page.path);
      taken.add(target);
      planned.push({ page, to: target });
    }

    const renames = planned.map(({ page, to }) => ({ from: page.path, to }));
    const newPathByOld = new Map(renames.map((item) => [item.from, item.to]));
    const linkPairs = renames.flatMap((item) =>
      wikiRenameLinkPairs(this.root(), item.from, item.to),
    );

    for (const { page, to } of planned) {
      await this.ensureParent(to);
      const file = this.app.vault.getAbstractFileByPath(page.path);
      if (file instanceof TFile) {
        await this.app.vault.rename(file, to);
      } else {
        await adapter.write(to, page.content);
        await adapter.remove(page.path);
      }
    }

    let wrote = false;
    const updated: WikiPage[] = [];
    for (const page of list) {
      const path = newPathByOld.get(page.path) ?? page.path;
      const content = rewriteWikiLinks(page.content, linkPairs);
      if (content !== page.content) {
        await adapter.write(path, content);
        wrote = true;
      }
      const parsed = parseFrontmatterTags(content);
      updated.push({
        path,
        title: detectTitle(path, content),
        content,
        body: parsed.body,
        tags: parsed.tags,
      });
    }

    // 历史遗留的 `#` 文件名链接（如 `[[wiki/开发工具/C#工业视觉学习路线]]`）：
    // 目标页已是 `CSharp…` 时确定性改写，避免只改文件名不改旧链接
    const knownPaths = updated.map((page) => page.path);
    const linkFixes: string[] = [];
    const finalPages: WikiPage[] = [];
    for (const page of updated) {
      const content = rewriteLegacySharpLinks(page.content, knownPaths);
      if (content === page.content) {
        finalPages.push(page);
        continue;
      }
      await adapter.write(page.path, content);
      wrote = true;
      linkFixes.push(page.path);
      const parsed = parseFrontmatterTags(content);
      finalPages.push({ ...page, content, body: parsed.body, tags: parsed.tags });
    }

    finalPages.sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
    if (renames.length > 0 || wrote) await this.refreshIndex();
    return { pages: finalPages, renames, linkFixes };
  }

  /**
   * 清掉 frontmatter 里 author / authors / creator 属性中的 `[[wiki 链接]]`。
   *
   * 这类属性（Web Clipper 常见）会让关系图谱多出一个虚接的作者节点，
   * 而且要清的不只是 `wiki/` 页面：`legacy/` 归档与 `raw/` 素材里的链接同样会被 Obsidian 索引。
   * 只删「含链接」的作者属性，纯文本作者名与其它字段保持原样。
   *
   * 传入 pages 时复用调用方已读的 wiki 页面，返回清理后的页面对象，避免再扫一遍盘。
   */
  async cleanAuthorLinks(
    pages?: WikiPage[],
  ): Promise<{ pages: WikiPage[]; changed: string[] }> {
    const adapter = this.app.vault.adapter;
    const changed: string[] = [];
    const updated: WikiPage[] = [];

    for (const page of pages ?? (await this.listPages())) {
      const content = stripAuthorLinks(page.content);
      if (content === page.content) {
        updated.push(page);
        continue;
      }
      await adapter.write(page.path, content);
      const parsed = parseFrontmatterTags(content);
      changed.push(page.path);
      updated.push({ ...page, content, body: parsed.body, tags: parsed.tags });
    }

    // 归档与素材目录不参与体检，但其中的链接一样会进关系图谱
    for (const name of ["raw", "legacy"] as const) {
      for (const path of await this.listMarkdown(wikiDir(this.root(), name), 0)) {
        try {
          const content = await adapter.read(path);
          const after = stripAuthorLinks(content);
          if (after === content) continue;
          await adapter.write(path, after);
          changed.push(path);
        } catch (error) {
          console.warn("[obplugin] 清理属性链接失败", path, error);
        }
      }
    }

    return { pages: updated, changed };
  }

  async appendLog(kind: WikiLogKind, message: string): Promise<void> {
    const path = joinVaultPath(this.root(), WIKI_LOG_FILE);
    let existing: string | null = null;
    // 只有「文件不存在」才允许新建；读失败若当作空文件，会用新表头覆盖全部历史
    if (await this.app.vault.adapter.exists(path)) {
      existing = await this.app.vault.adapter.read(path);
    }
    const content = appendLogContent(existing, formatLogEntry(kind, message, Date.now()));
    await this.ensureParent(path);
    await this.app.vault.adapter.write(path, content);
  }

  async readTodo(): Promise<string | null> {
    const path = joinVaultPath(this.root(), WIKI_TODO_FILE);
    if (!(await this.app.vault.adapter.exists(path))) return null;
    // 读失败不能返回 null：调用方会把 todo.md 当空文件覆盖，抹掉用户手写的「## 手动待办」
    return await this.app.vault.adapter.read(path);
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
    await ensureParentFolder(this.app, path);
  }
}

function detectTitle(path: string, content: string): string {
  const match = content.match(/^\s*#\s+(.+?)\s*$/m);
  return match ? match[1].trim() : titleFromPath(path);
}

/** frontmatter.tags 可能是数组，也可能是逗号 / 空格分隔的字符串，统一成字符串数组 */
function readCacheTags(frontmatter: Record<string, unknown> | undefined): string[] {
  const raw = frontmatter?.tags;
  if (Array.isArray(raw)) return raw.filter((tag): tag is string => typeof tag === "string");
  if (typeof raw === "string") return raw.split(/[,\s，、]+/).filter(Boolean);
  return [];
}
