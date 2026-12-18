/**
 * 「导出」功能：把当前笔记导出为 DOCX / PDF / EPUB / HTML（单文件），PDF 另有排版预览、
 * 合并导出（含链接到的子笔记）与整文件夹批量导出。
 *
 * 命令注册、导出流水线与设置卡片都收敛在这里；共享的保存/更新逻辑在 core。
 */
import { TFile, TFolder } from "obsidian";
import type { TAbstractFile } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { prepareSaveExport, resolvePathVariables, sanitizeFileName, writeSavePlan } from "../../core/save";
import { startProgressNotice } from "../../core/ui/progress-notice";
import type { SavePlan } from "../../core/save";
import { parseMarkdown } from "./markdown/parse";
import { degradeNoteEmbeds, expandNoteEmbeds } from "./markdown/note-embed";
import { buildDocument } from "./docx/builder";
import { buildEpub } from "./epub/build";
import { buildSingleFileHtml } from "./html/build";
import { resolveNoteFile } from "./epub/links";
import { ImageResolver } from "./images/resolve";
import { renderPdf } from "./pdf/export";
import { buildMergedPdf, collectMergedChapters } from "./pdf/merge";
import { resolvePdfSettings } from "./pdf/options";
import { metadataFromFrontmatter } from "./pdf/metadata";
import { PdfExportModal } from "./ui/pdf-export-modal";
import type { ExportFormat } from "./ui/pdf-export-modal";
import { FolderPickerModal } from "./ui/folder-picker-modal";
import { exportSettingsCard } from "./settings-card";
import { errorMessage } from "../../core/errors";

import { Notice } from "../../core/ui/notice";
/** 渲染结果：字节 + 未嵌入的图片清单（口径三条流水线一致） */
type RenderOutput = {
  bytes: Uint8Array;
  missing: { linkpath: string; reason: string }[];
};

/**
 * 注册三条导出命令（PDF / DOCX / EPUB）：都进同一个导出弹窗，只是默认选中对应格式。
 * 命令 ID 保持历史值，用户已绑定的快捷键不失效。
 */
function register(plugin: FeatureHost): FeatureRegistration {
  const openFile = (): TFile | null => {
    const file = plugin.app.workspace.getActiveFile();
    // 没有打开笔记，或当前文件不是 markdown 时隐藏命令
    return file && file.extension === "md" ? file : null;
  };

  const commands = [
    plugin.addCommand({
      id: "export-current-note-as-docx",
      name: "导出当前笔记为内嵌图片DOCX",
      checkCallback: (checking: boolean) => {
        const file = openFile();
        if (!file) return false;
        if (!checking) openExportDialog(plugin, file, "docx");
        return true;
      },
    }),

    plugin.addCommand({
      id: "export-current-note-as-pdf",
      name: "导出当前笔记为 PDF",
      checkCallback: (checking: boolean) => {
        const file = openFile();
        if (!file) return false;
        if (!checking) openExportDialog(plugin, file, "pdf");
        return true;
      },
    }),

    plugin.addCommand({
      id: "export-current-note-as-epub",
      name: "导出当前笔记为 EPUB",
      checkCallback: (checking: boolean) => {
        const file = openFile();
        if (!file) return false;
        if (!checking) openExportDialog(plugin, file, "epub");
        return true;
      },
    }),

    plugin.addCommand({
      id: "export-current-note-as-html",
      name: "导出当前笔记为 HTML（单文件）",
      checkCallback: (checking: boolean) => {
        const file = openFile();
        if (!file) return false;
        if (!checking) openExportDialog(plugin, file, "html");
        return true;
      },
    }),
  ];

  return {
    dispose: () => {
      for (const command of commands) plugin.removeCommand(command.id);
    },
  };
}

/* ============================ 单篇导出 ============================ */

/** 导出当前笔记为 DOCX */
function exportNote(plugin: FeatureHost, file: TFile): Promise<boolean> {
  return exportWithNotices(plugin, file, {
    label: "DOCX",
    extension: "docx",
    filterName: "Word 文档",
    title: "导出为内嵌图片 DOCX",
    render: (tree, resolver) => buildDocument(tree, resolver, file.basename),
  });
}

/** 导出当前笔记为 PDF（隐藏窗口渲染，不弹打印对话框） */
function exportNoteAsPdf(plugin: FeatureHost, file: TFile): Promise<boolean> {
  return exportWithNotices(plugin, file, {
    label: "PDF",
    extension: "pdf",
    filterName: "PDF 文档",
    title: "导出为 PDF",
    render: pdfRenderer(plugin, file),
  });
}

/** 导出当前笔记为 EPUB（递归收录链接到的子笔记，合并成一本书） */
function exportNoteAsEpub(plugin: FeatureHost, file: TFile): Promise<boolean> {
  return exportWithNotices(plugin, file, {
    label: "EPUB",
    extension: "epub",
    filterName: "EPUB 电子书",
    title: "导出为 EPUB",
    // EPUB 自己按链接把子笔记收录成章节，这里不要提前内联
    inlineNoteEmbeds: false,
    // EPUB 需要自己读子笔记，这里忽略已解析的 tree
    render: () => buildEpub(plugin.app, file, { tableDefaults: plugin.settings.tablePlus }),
  });
}

/** 导出当前笔记为 HTML（单文件：图片与样式全部内联） */
function exportNoteAsHtml(plugin: FeatureHost, file: TFile): Promise<boolean> {
  const frontmatter = plugin.app.metadataCache.getFileCache(file)?.frontmatter;
  const meta = htmlMetaOf(file, frontmatter);
  return exportWithNotices(plugin, file, {
    label: "HTML",
    extension: "html",
    filterName: "HTML 网页",
    title: "导出为 HTML（单文件）",
    render: async (tree, resolver) => {
      const markdown = await plugin.app.vault.cachedRead(file);
      const html = await buildSingleFileHtml(plugin.app, file, tree, resolver, {
        meta,
        table: { markdown, defaults: plugin.settings.tablePlus },
      });
      return { bytes: new TextEncoder().encode(html.html), missing: html.missing };
    },
  });
}

/** 从 front matter 取 HTML 文档元数据（title 用笔记名，其余留空则省略标签） */
function htmlMetaOf(
  file: TFile,
  frontmatter?: Record<string, unknown>,
): import("./html/build").HtmlDocumentMeta {
  const pick = (keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = frontmatter?.[key];
      if (typeof value === "string" && value.trim()) return value.trim();
      if (Array.isArray(value) && value.length > 0) {
        return value.filter((item) => typeof item === "string").join(", ");
      }
    }
    return undefined;
  };
  return {
    title: file.basename,
    author: pick(["author", "authors"]),
    description: pick(["description", "summary"]),
    cover: pick(["cover", "image"]),
  };
}

/** 打开导出弹窗：预览 + 格式（PDF / DOCX / EPUB / HTML）+ PDF 排版参数与导出范围 */
function openExportDialog(plugin: FeatureHost, file: TFile, format: ExportFormat): void {
  const frontmatter = plugin.app.metadataCache.getFileCache(file)?.frontmatter;

  void (async () => {
    try {
      const markdown = await plugin.app.vault.cachedRead(file);
      new PdfExportModal(plugin.app, {
        markdown,
        filePath: file.path,
        format,
        target: {
          folder: plugin.settings.exportModule.folder,
          conflictMode: plugin.settings.exportModule.conflictMode,
        },
        settings: resolvePdfSettings(plugin.settings.exportModule.pdf, frontmatter),
        tableDefaults: plugin.settings.tablePlus,
        onSettingsChange: (next) => {
          Object.assign(plugin.settings.exportModule.pdf, next);
          void plugin.saveSettings();
        },
        collectMerged: () => collectMergedChapters(plugin.app, file, plugin.settings.tablePlus),
        onExport: ({ format: chosen, scope }) => {
          if (chosen === "docx") return exportNote(plugin, file);
          if (chosen === "epub") return exportNoteAsEpub(plugin, file);
          if (chosen === "html") return exportNoteAsHtml(plugin, file);
          if (scope === "merged") return exportMergedPdf(plugin, file);
          if (scope === "folder") {
            // 文件夹批量会再弹一个选择器，先把预览关掉再走
            batchExportFolder(plugin);
            return Promise.resolve(true);
          }
          return exportNoteAsPdf(plugin, file);
        },
      }).open();
    } catch (error) {
      console.error("[obplugin] 打开导出弹窗失败", error);
      new Notice(`打开导出弹窗失败：${errorMessage(error)}`, 8000);
    }
  })();
}

/**
 * PDF 渲染器：排版参数来自设置，笔记 front matter 可逐篇覆盖
 * （pdf-page-size / pdf-margin / pdf-header / pdf-footer / pdf-print-background）。
 */
function pdfRenderer(
  plugin: FeatureHost,
  file: TFile,
): (tree: ReturnType<typeof parseMarkdown>, resolver: ImageResolver) => Promise<RenderOutput> {
  const frontmatter = plugin.app.metadataCache.getFileCache(file)?.frontmatter;
  const pdf = resolvePdfSettings(plugin.settings.exportModule.pdf, frontmatter);
  const metadata = metadataFromFrontmatter(frontmatter);
  return async (tree, resolver) => {
    const markdown = await plugin.app.vault.cachedRead(file);
    return renderPdf(tree, resolver, file.basename, pdf, metadata, {
      markdown,
      defaults: plugin.settings.tablePlus,
    });
  };
}

/* ============================ 合并 / 批量导出 ============================ */

/** 合并导出：当前笔记 + 链接到的子笔记 → 一本 PDF，每篇一章 */
function exportMergedPdf(plugin: FeatureHost, file: TFile): Promise<boolean> {
  const frontmatter = plugin.app.metadataCache.getFileCache(file)?.frontmatter;
  const pdf = resolvePdfSettings(plugin.settings.exportModule.pdf, frontmatter);
  const metadata = metadataFromFrontmatter(frontmatter);

  return exportWithNotices(plugin, file, {
    label: "合并 PDF",
    extension: "pdf",
    filterName: "PDF 文档",
    title: "合并导出为 PDF",
    fileName: `${file.basename}-合集`,
    // 合并导出把嵌入笔记当成独立章节，内联会重复正文
    inlineNoteEmbeds: false,
    render: () => buildMergedPdf(plugin.app, file, pdf, metadata, plugin.settings.tablePlus),
  });
}

/** 批量导出：选一个文件夹，把里面所有 markdown 逐篇导出成 PDF */
function batchExportFolder(plugin: FeatureHost): void {
  if (!plugin.settings.exportModule.folder.trim()) {
    new Notice(
      "批量导出需要固定的落盘位置：请先在 设置 → 导出 → 默认导出目录 填一个目录",
      12000,
    );
    return;
  }

  new FolderPickerModal(plugin.app, (folder) => {
    void runBatchExport(plugin, folder);
  }).open();
}

async function runBatchExport(plugin: FeatureHost, folder: TFolder): Promise<void> {
  const files = markdownFilesIn(folder);
  if (files.length === 0) {
    new Notice(`「${folder.isRoot() ? "全库" : folder.path}」下没有 markdown 笔记`, 6000);
    return;
  }

  const progress = startProgressNotice(`正在批量导出 1/${files.length}：${files[0].basename}`);
  const failures: string[] = [];
  let done = 0;

  for (const [index, file] of files.entries()) {
    progress.update(`正在批量导出 ${index + 1}/${files.length}：${file.basename}`);
    try {
      const options: ExportOptions = {
        label: "PDF",
        extension: "pdf",
        filterName: "PDF 文档",
        title: "批量导出为 PDF",
        render: pdfRenderer(plugin, file),
      };
      const plan = await prepareExport(plugin, file, options, relativeDirOf(file, folder));
      if (!plan) continue;
      await renderAndWrite(plugin, file, options, plan);
      done += 1;
    } catch (error) {
      console.error(`[obplugin] 批量导出失败：${file.path}`, error);
      failures.push(`${file.basename}：${errorMessage(error)}`);
    }
  }

  if (failures.length === 0) {
    progress.finish(`批量导出完成：共 ${done} 篇 PDF`, 8000);
    return;
  }
  progress.finish(
    `批量导出完成：成功 ${done} 篇，失败 ${failures.length} 篇\n${failures.slice(0, 3).join("\n")}`,
    15000,
  );
}

/** 递归列出文件夹内所有 markdown（按路径排序，顺序稳定） */
function markdownFilesIn(folder: TFolder): TFile[] {
  const files: TFile[] = [];
  const walk = (current: TFolder): void => {
    for (const child of current.children as TAbstractFile[]) {
      if (child instanceof TFile) {
        if (child.extension === "md") files.push(child);
      } else if (child instanceof TFolder) {
        walk(child);
      }
    }
  };
  walk(folder);
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

/**
 * 批量导出时笔记在所选文件夹里的相对子目录（不含文件名）。
 * 保留原目录结构，避免不同子目录里的同名笔记在导出目录里互相挤成「xxx (1)」。
 */
function relativeDirOf(file: TFile, root: TFolder): string {
  if (root.isRoot()) {
    const slash = file.path.lastIndexOf("/");
    return slash > 0 ? file.path.slice(0, slash) : "";
  }
  const prefix = `${root.path}/`;
  if (!file.path.startsWith(prefix)) return "";
  const rest = file.path.slice(prefix.length);
  const slash = rest.lastIndexOf("/");
  return slash > 0 ? rest.slice(0, slash) : "";
}

/* ============================ 导出流水线 ============================ */

interface ExportOptions {
  label: string;
  extension: string;
  filterName: string;
  title?: string;
  /** 覆盖默认文件名（默认取笔记名；合并导出用「xxx-合集」） */
  fileName?: string;
  /** 是否把整行 `![[笔记]]` 展开成正文（合并 / EPUB 有自己的章节模型，传 false） */
  inlineNoteEmbeds?: boolean;
  render: (
    tree: ReturnType<typeof parseMarkdown>,
    resolver: ImageResolver,
  ) => Promise<RenderOutput>;
}

/**
 * 把设置里的目录 / 文件名模板代入当前笔记与时间。
 * 目录模板与文件名模板共用同一套 {{变量}}；明确传了 fileName（合并导出）时不套模板。
 */
function resolveTarget(
  plugin: FeatureHost,
  file: TFile,
  options: ExportOptions,
): { folder: string; fileName: string } {
  const settings = plugin.settings.exportModule;
  const context = { fileName: file.basename, vaultName: plugin.app.vault.getName() };
  const folder = resolvePathVariables(settings.folder, context).trim();
  const template = settings.fileNameTemplate.trim();
  const fileName =
    options.fileName ??
    (template ? resolvePathVariables(template, context).trim() : file.basename) ??
    file.basename;
  return { folder, fileName: fileName || file.basename };
}

/** 把相对子目录拼到导出目录后面；每段按文件名规则清洗，空段跳过 */
function joinSubfolder(folder: string, sub: string): string {
  if (!sub) return folder;
  const cleaned = sub
    .split("/")
    .map((segment) => sanitizeFileName(segment))
    .filter(Boolean)
    .join("/");
  if (!cleaned) return folder;
  return folder ? `${folder.replace(/[\\/]+$/, "")}/${cleaned}` : cleaned;
}

/**
 * 统一导出流水线（先定位置、再渲染写入）：
 * 1. 先弹系统「另存为」或算好目录路径 —— 对话框必须立刻出现，等渲染完再弹会像点了没反应
 * 2. 再读笔记、渲染、写字节
 * 不弹任何提示、失败直接抛错 —— 提示由单篇（exportWithNotices）或批量导出自己汇总。
 */
async function prepareExport(
  plugin: FeatureHost,
  file: TFile,
  options: ExportOptions,
  relativeDir = "",
): Promise<SavePlan | null> {
  const target = resolveTarget(plugin, file, options);
  return prepareSaveExport(plugin.app, {
    fileName: target.fileName,
    folder: joinSubfolder(target.folder, relativeDir),
    overwrite: plugin.settings.exportModule.conflictMode === "overwrite",
    extension: options.extension,
    filterName: options.filterName,
    title: options.title,
  });
}

async function renderAndWrite(
  plugin: FeatureHost,
  file: TFile,
  options: ExportOptions,
  plan: SavePlan,
): Promise<{ path: string; overwrote: boolean; missing: number }> {
  let markdown = await plugin.app.vault.cachedRead(file);
  // 整行 ![[笔记]] 直接内联成正文，比在 PDF/DOCX 里显示「图片缺失」更接近阅读视图
  if (options.inlineNoteEmbeds !== false) {
    markdown = await expandNoteEmbeds(markdown, async (target) => {
      const note = resolveNoteFile(plugin.app, target, file.path);
      if (!note) return null;
      return { path: note.path, markdown: await plugin.app.vault.cachedRead(note) };
    });
  }
  const tree = parseMarkdown(markdown);
  // 行内 / 未展开的笔记嵌入降级成笔记名，避免被当成图片去解析
  degradeNoteEmbeds(tree, (linkpath) => resolveNoteFile(plugin.app, linkpath, file.path) !== null);
  const resolver = new ImageResolver(plugin.app, file.path);
  const { bytes, missing } = await options.render(tree, resolver);

  const result = await writeSavePlan(plugin.app, plan, bytes);
  if (missing.length > 0) console.warn("[obplugin] 未嵌入的图片：", missing);
  return { path: result.path, overwrote: result.overwrote, missing: missing.length };
}

/**
 * 单篇导出的提示包装：先定位置（可能弹另存为），再显示进度、渲染写入。
 * 返回 true = 真的导出了（弹窗据此关闭）；false = 用户取消或失败（弹窗保持打开）。
 */
async function exportWithNotices(
  plugin: FeatureHost,
  file: TFile,
  options: ExportOptions,
): Promise<boolean> {
  let plan: SavePlan | null;
  try {
    plan = await prepareExport(plugin, file, options);
  } catch (error) {
    console.error(`[obplugin] 导出 ${options.label} 失败`, error);
    new Notice(`导出 ${options.label} 失败：${errorMessage(error)}`, 12000);
    return false;
  }
  if (!plan) {
    new Notice("已取消导出");
    return false;
  }

  const progress = startProgressNotice(`正在导出 ${options.label}…`);
  try {
    const result = await renderAndWrite(plugin, file, options, plan);

    const action = result.overwrote ? "已覆盖" : "已导出";
    if (result.missing > 0) {
      progress.finish(
        `${action}：${result.path}\n其中 ${result.missing} 张图片未能嵌入，文中已标注【图片缺失】`,
        12000,
      );
    } else {
      progress.finish(`${action}：${result.path}`, 6000);
    }
    return true;
  } catch (error) {
    console.error(`[obplugin] 导出 ${options.label} 失败`, error);
    new Notice(`导出 ${options.label} 失败：${errorMessage(error)}`, 12000);
    return false;
  } finally {
    progress.finish();
  }
}

export const exportFeature: FeatureModule = {
  id: "export",
  name: "导出",
  register,
  settingsCard: exportSettingsCard,
};
