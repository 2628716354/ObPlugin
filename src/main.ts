/**
 * 插件主入口。
 * 注册命令「导出当前笔记为内嵌图片 DOCX」「导出当前笔记为 PDF」与设置面板（含检查更新）。
 * 流水线：读取笔记 → markdown 解析 → 图片解析 → 共享渲染层 → 打包 → 保存。
 */
import { Notice, Plugin, TFile } from "obsidian";
import { Packer } from "docx";
import { parseMarkdown } from "./markdown/parse";
import { buildDocument } from "./docx/builder";
import { ImageResolver } from "./images/resolve";
import { saveDocx, saveDocxToFolder, savePdf } from "./save";
import { renderPdf } from "./pdf/export";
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

  /** 导出当前笔记 */
  private async exportNote(file: TFile): Promise<void> {
    const progress = new Notice("正在导出 DOCX…", 0);

    try {
      // 1) 读取笔记正文
      const markdown = await this.app.vault.cachedRead(file);

      // 2) markdown 解析（含 wiki 图片语法转换）
      const tree = parseMarkdown(markdown);

      // 3) 图片解析 + docx 文档构造
      const resolver = new ImageResolver(this.app, file.path);
      const { doc, missing } = await buildDocument(tree, resolver, file.basename);

      // 4) 打包为 docx 二进制（图片已全部内嵌进包体）
      const blob = await Packer.toBlob(doc);
      const bytes = new Uint8Array(await blob.arrayBuffer());

      // 5) 保存：配置了默认目录就直接写入，否则弹系统另存为
      const fileName = `${file.basename}.docx`;
      const exportFolder = this.settings.exportModule.folder.trim();
      const overwrite = this.settings.exportModule.conflictMode === "overwrite";
      const result = exportFolder
        ? await saveDocxToFolder(this.app, bytes, fileName, exportFolder, overwrite)
        : await saveDocx(this.app, bytes, fileName, overwrite);
      if (!result) {
        new Notice("已取消导出");
        return;
      }
      const action = result.overwrote ? "已覆盖" : "已导出";
      const savedPath = result.path;

      if (missing.length > 0) {
        console.warn("[obplugin] 未嵌入的图片：", missing);
        new Notice(
          `${action}：${savedPath}\n其中 ${missing.length} 张图片未能嵌入，文中已标注【图片缺失】`,
          12000,
        );
      } else {
        new Notice(`${action}：${savedPath}`, 6000);
      }
    } catch (error) {
      console.error("[obplugin] 导出 DOCX 失败", error);
      new Notice(`导出失败：${error instanceof Error ? error.message : String(error)}`, 12000);
    } finally {
      progress.hide();
    }
  }

  /** 导出当前笔记为 PDF（隐藏窗口渲染，不弹打印对话框） */
  private async exportNoteAsPdf(file: TFile): Promise<void> {
    const progress = new Notice("正在生成 PDF…", 0);

    try {
      const markdown = await this.app.vault.cachedRead(file);
      const tree = parseMarkdown(markdown);
      const resolver = new ImageResolver(this.app, file.path);
      const bytes = await renderPdf(tree, resolver, file.basename);

      const overwrite = this.settings.exportModule.conflictMode === "overwrite";
      const result = await savePdf(
        this.app,
        bytes,
        `${file.basename}.pdf`,
        this.settings.exportModule.folder,
        overwrite,
      );
      if (!result) {
        new Notice("已取消导出");
        return;
      }
      new Notice(`${result.overwrote ? "已覆盖" : "已导出"}：${result.path}`, 6000);
    } catch (error) {
      console.error("[obplugin] 导出 PDF 失败", error);
      new Notice(`导出 PDF 失败：${error instanceof Error ? error.message : String(error)}`, 12000);
    } finally {
      progress.hide();
    }
  }
}
