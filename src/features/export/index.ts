/**
 * 「导出」功能：把当前笔记导出为 DOCX / PDF / EPUB。
 *
 * 命令注册、导出流水线与设置卡片都收敛在这里；共享的保存/更新逻辑在 core。
 */
import { Notice, TFile } from "obsidian";
import { Packer } from "docx";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { saveExport } from "../../core/save";
import { parseMarkdown } from "./markdown/parse";
import { buildDocument } from "./docx/builder";
import { buildEpub } from "./epub/build";
import { ImageResolver } from "./images/resolve";
import { renderPdf } from "./pdf/export";
import { resolvePdfSettings } from "./pdf/options";
import { metadataFromFrontmatter } from "./pdf/metadata";
import { PdfPreviewModal } from "./ui/preview-modal";
import { exportSettingsCard } from "./settings-card";
import { errorMessage } from "../../core/errors";

/** 注册三个导出命令（命令 ID 保持不变，避免用户快捷键失效） */
function register(plugin: FeatureHost): FeatureRegistration {
  const commands = [
    plugin.addCommand({
      id: "export-current-note-as-docx",
      name: "导出当前笔记为内嵌图片DOCX",
      checkCallback: (checking: boolean) => {
        const file = plugin.app.workspace.getActiveFile();
        // 没有打开笔记，或当前文件不是 markdown 时隐藏命令
        if (!file || file.extension !== "md") return false;
        if (!checking) void exportNote(plugin, file);
        return true;
      },
    }),

    plugin.addCommand({
      id: "export-current-note-as-pdf",
      name: "导出当前笔记为 PDF",
      checkCallback: (checking: boolean) => {
        const file = plugin.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void exportNoteAsPdf(plugin, file);
        return true;
      },
    }),

    plugin.addCommand({
      id: "preview-current-note-pdf-layout",
      name: "预览当前笔记的 PDF 排版",
      checkCallback: (checking: boolean) => {
        const file = plugin.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) previewNoteAsPdf(plugin, file);
        return true;
      },
    }),

    plugin.addCommand({
      id: "export-current-note-as-epub",
      name: "导出当前笔记为 EPUB",
      checkCallback: (checking: boolean) => {
        const file = plugin.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void exportNoteAsEpub(plugin, file);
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

/** 导出当前笔记为 DOCX */
function exportNote(plugin: FeatureHost, file: TFile): void {
  void runExport(plugin, file, {
    label: "DOCX",
    extension: "docx",
    filterName: "Word 文档",
    title: "导出为内嵌图片 DOCX",
    render: async (tree, resolver) => {
      const { doc, missing } = await buildDocument(tree, resolver, file.basename);
      // 打包为 docx 二进制（图片已全部内嵌进包体）
      const blob = await Packer.toBlob(doc);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return { bytes, missing };
    },
  });
}

/** 预览当前笔记的 PDF 排版（不落盘，确认后再导出） */
function previewNoteAsPdf(plugin: FeatureHost, file: TFile): void {
  void (async () => {
    try {
      const frontmatter = plugin.app.metadataCache.getFileCache(file)?.frontmatter;
      const markdown = await plugin.app.vault.cachedRead(file);
      new PdfPreviewModal(plugin.app, {
        markdown,
        filePath: file.path,
        title: file.basename,
        settings: resolvePdfSettings(plugin.settings.exportModule.pdf, frontmatter),
        onExport: () => exportNoteAsPdf(plugin, file),
      }).open();
    } catch (error) {
      console.error("[obplugin] 打开 PDF 预览失败", error);
      new Notice(`打开预览失败：${errorMessage(error)}`, 8000);
    }
  })();
}

/** 导出当前笔记为 PDF（隐藏窗口渲染，不弹打印对话框） */
function exportNoteAsPdf(plugin: FeatureHost, file: TFile): void {
  // 排版参数来自设置，笔记 front matter 可逐篇覆盖（pdf-page-size / pdf-margin / ...）
  const frontmatter = plugin.app.metadataCache.getFileCache(file)?.frontmatter;
  const pdf = resolvePdfSettings(plugin.settings.exportModule.pdf, frontmatter);
  const metadata = metadataFromFrontmatter(frontmatter);

  void runExport(plugin, file, {
    label: "PDF",
    extension: "pdf",
    filterName: "PDF 文档",
    title: "导出为 PDF",
    render: (tree, resolver) => renderPdf(tree, resolver, file.basename, pdf, metadata),
  });
}

/** 导出当前笔记为 EPUB（递归收录链接到的子笔记，合并成一本书） */
function exportNoteAsEpub(plugin: FeatureHost, file: TFile): void {
  void runExport(plugin, file, {
    label: "EPUB",
    extension: "epub",
    filterName: "EPUB 电子书",
    title: "导出为 EPUB",
    // EPUB 需要自己读子笔记，这里忽略已解析的 tree
    render: () => buildEpub(plugin.app, file),
  });
}

/**
 * 统一导出流水线：读笔记 → 解析 → 渲染 → 保存 → 提示。
 * DOCX / PDF / EPUB 的差异（打包步骤、扩展名、文案）通过参数注入，
 * 缺失图片提示口径三条流水线完全一致。
 */
async function runExport(
  plugin: FeatureHost,
  file: TFile,
  options: {
    label: string;
    extension: string;
    filterName: string;
    title?: string;
    render: (
      tree: ReturnType<typeof parseMarkdown>,
      resolver: ImageResolver,
    ) => Promise<{ bytes: Uint8Array; missing: { linkpath: string; reason: string }[] }>;
  },
): Promise<void> {
  const progress = new Notice(`正在导出 ${options.label}…`, 0);

  try {
    const markdown = await plugin.app.vault.cachedRead(file);
    const tree = parseMarkdown(markdown);
    const resolver = new ImageResolver(plugin.app, file.path);
    const { bytes, missing } = await options.render(tree, resolver);

    const result = await saveExport(plugin.app, bytes, {
      fileName: file.basename,
      folder: plugin.settings.exportModule.folder,
      overwrite: plugin.settings.exportModule.conflictMode === "overwrite",
      extension: options.extension,
      filterName: options.filterName,
      title: options.title,
    });
    if (!result) {
      new Notice("已取消导出");
      return;
    }

    const action = result.overwrote ? "已覆盖" : "已导出";
    if (missing.length > 0) {
      console.warn("[obplugin] 未嵌入的图片：", missing);
      new Notice(
        `${action}：${result.path}\n其中 ${missing.length} 张图片未能嵌入，文中已标注【图片缺失】`,
        12000,
      );
    } else {
      new Notice(`${action}：${result.path}`, 6000);
    }
  } catch (error) {
    console.error(`[obplugin] 导出 ${options.label} 失败`, error);
    new Notice(
      `导出 ${options.label} 失败：${errorMessage(error)}`,
      12000,
    );
  } finally {
    progress.hide();
  }
}

export const exportFeature: FeatureModule = {
  id: "export",
  name: "导出",
  register,
  settingsCard: exportSettingsCard,
};
