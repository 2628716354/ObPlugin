/**
 * 插件主入口。
 * 注册命令「导出当前笔记为内嵌图片 DOCX」「导出当前笔记为 PDF」「导出当前笔记为 EPUB」
 * 与设置面板（含检查更新）。
 * 流水线：读取笔记 → markdown 解析 → 图片解析 → 共享渲染层 → 打包 → 保存。
 */
import { Notice, Plugin, TFile } from "obsidian";
import { Packer } from "docx";
import { parseMarkdown } from "./markdown/parse";
import { buildDocument } from "./docx/builder";
import { buildEpub } from "./epub/build";
import { ImageResolver } from "./images/resolve";
import { saveExport } from "./save";
import { renderPdf } from "./pdf/export";
import { LlmChatView, VIEW_TYPE_LLM_CHAT } from "./ui/llm-chat-view";
import {
  ObPluginSettingTab,
  type ObPluginSettings,
  type UpdateCheckResult,
  compareVersion,
  fetchLatestVersion,
  normalizeSettings,
} from "./settings";

export default class ObPluginPlugin extends Plugin {
  // 用 normalizeSettings(null) 生成初始值，避免与 DEFAULT_SETTINGS 共享嵌套对象引用
  settings: ObPluginSettings = normalizeSettings(null);

  async onload(): Promise<void> {
    await this.loadSettings();

    // 命令面板入口
    this.addCommand({
      id: "export-current-note-as-docx",
      name: "导出当前笔记为内嵌图片DOCX",
      checkCallback: (checking: boolean) => {
        const file = this.app.workspace.getActiveFile();
        // 没有打开笔记，或当前文件不是 markdown 时隐藏命令
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.exportNote(file);
        return true;
      },
    });

    this.addCommand({
      id: "export-current-note-as-pdf",
      name: "导出当前笔记为 PDF",
      checkCallback: (checking: boolean) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.exportNoteAsPdf(file);
        return true;
      },
    });

    this.addCommand({
      id: "export-current-note-as-epub",
      name: "导出当前笔记为 EPUB",
      checkCallback: (checking: boolean) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.exportNoteAsEpub(file);
        return true;
      },
    });

    // LLM 对话面板：右侧边栏视图 + 命令 + 功能区图标
    this.registerView(VIEW_TYPE_LLM_CHAT, (leaf) => new LlmChatView(leaf, this));
    this.addCommand({
      id: "open-llm-chat",
      name: "打开 LLM 对话面板",
      callback: () => void this.openLlmChat(),
    });
    this.addRibbonIcon("message-square", "LLM 对话", () => void this.openLlmChat());

    // 设置面板：版本信息 + 检查更新
    this.addSettingTab(new ObPluginSettingTab(this.app, this));
    if (this.settings.autoCheckUpdates) {
      // 启动时最多每 6 小时检查一次，避免频繁请求触发接口限流
      const due = Date.now() - (this.settings.lastCheckAt ?? 0) > 6 * 60 * 60 * 1000;
      if (due) this.app.workspace.onLayoutReady(() => void this.checkForUpdates(true));
    }
  }

  async loadSettings(): Promise<void> {
    // 深合并 + 旧结构迁移，保证 settings 永远是完整可用的当前结构
    this.settings = normalizeSettings(await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /**
   * 检查最新版本。
   * @param silent 为 true 时只在发现新版本时提示（启动自动检查用），面板主动检查传 false
   */
  async checkForUpdates(silent: boolean): Promise<UpdateCheckResult> {
    const currentVersion = this.manifest.version;
    try {
      const latest = await fetchLatestVersion();
      if (!latest) return { state: "error", message: "未获取到版本号" };

      if (compareVersion(latest, currentVersion) > 0) {
        new Notice(`ObPlugin 发现新版本 ${latest}，可在设置面板中更新`, 8000);
        return { state: "update", latest };
      }
      if (!silent) new Notice(`已是最新版本（${currentVersion}）`);
      return { state: "latest", latest };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!silent) new Notice(`检查更新失败：${message}`, 8000);
      return { state: "error", message };
    } finally {
      // 成功或失败都记录本次尝试，避免网络失败时每次启动都重跑 4 个请求
      this.settings.lastCheckAt = Date.now();
      try {
        await this.saveSettings();
      } catch (error) {
        console.warn("[obplugin] 保存检查时间失败", error);
      }
    }
  }

  /** 打开（或聚焦）右侧 LLM 对话面板 */
  private async openLlmChat(): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_LLM_CHAT);
    if (existing.length > 0) {
      await workspace.revealLeaf(existing[0]);
      return;
    }

    const leaf = workspace.getRightLeaf(false);
    if (!leaf) {
      new Notice("无法打开右侧面板");
      return;
    }
    await leaf.setViewState({ type: VIEW_TYPE_LLM_CHAT, active: true });
    await workspace.revealLeaf(leaf);
  }

  /** 导出当前笔记为 DOCX */
  private exportNote(file: TFile): void {
    void this.runExport(file, {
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

  /** 导出当前笔记为 PDF（隐藏窗口渲染，不弹打印对话框） */
  private exportNoteAsPdf(file: TFile): void {
    void this.runExport(file, {
      label: "PDF",
      extension: "pdf",
      filterName: "PDF 文档",
      title: "导出为 PDF",
      render: (tree, resolver) => renderPdf(tree, resolver, file.basename),
    });
  }

  /** 导出当前笔记为 EPUB（递归收录链接到的子笔记，合并成一本书） */
  private exportNoteAsEpub(file: TFile): void {
    void this.runExport(file, {
      label: "EPUB",
      extension: "epub",
      filterName: "EPUB 电子书",
      title: "导出为 EPUB",
      // EPUB 需要自己读子笔记，这里忽略已解析的 tree
      render: () => buildEpub(this.app, file),
    });
  }

  /**
   * 统一导出流水线：读笔记 → 解析 → 渲染 → 保存 → 提示。
   * DOCX / PDF / EPUB 的差异（打包步骤、扩展名、文案）通过参数注入，
   * 缺失图片提示口径三条流水线完全一致。
   */
  private async runExport(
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
      const markdown = await this.app.vault.cachedRead(file);
      const tree = parseMarkdown(markdown);
      const resolver = new ImageResolver(this.app, file.path);
      const { bytes, missing } = await options.render(tree, resolver);

      const result = await saveExport(this.app, bytes, {
        fileName: file.basename,
        folder: this.settings.exportModule.folder,
        overwrite: this.settings.exportModule.conflictMode === "overwrite",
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
        `导出 ${options.label} 失败：${error instanceof Error ? error.message : String(error)}`,
        12000,
      );
    } finally {
      progress.hide();
    }
  }
}
