/**
 * 「AnyToMd」卡片状态分片：转化器运行时的检测、下载进度、重装与移除。
 *
 * 交互与 Wiki 卡片的 ACP 运行时块一致：状态文案 + 进度条 + 动作按钮；
 * 安装/卸载的异步过程在闭包里共享，不把瞬时量放进 Alpine 响应式状态。
 */
import { Notice } from "obsidian";
import {
  anydocStatus,
  checkAnyDocUpdate as checkUpdate,
  installAnyDoc as installConverter,
  openAnyDocDirectory,
  testAnyDoc,
  uninstallAnyDoc as removeConverter,
} from "../../../features/any-to-md/runtime";
import { errorMessage } from "../../errors";
import type { SettingsContext } from "./types";

export interface AnyToMdState {
  /** 是否启用右键转换（与 ACP 的启用开关同构，关闭后右键菜单不再出现） */
  anyToMdEnabled: boolean;
  /** 运行时单选值：只有一个运行时，固定为 anydoc，做单选框只为与 ACP 一致 */
  anydocRuntimeId: string;
  /** 转换器是否已装好；卡片据此切换「下载 / 重新安装 + 移除」 */
  anydocInstalled: boolean;
  /** 当前平台是否有对应运行时（移动端 / 不支持的架构为 false） */
  anydocSupported: boolean;
  /** 状态文案：未安装 / 已安装 v0.2.5 / 当前平台不支持 */
  anydocStatusText: string;
  anydocBusy: boolean;
  anydocProgressVisible: boolean;
  anydocProgressStyle: string;
  anydocProgressText: string;
  refreshAnyDoc(): void;
  /** 保存「启用右键转换」并即时生效（右键菜单每次弹都读设置，无需重挂） */
  persistAnyToMd(): void;
  /** 在系统文件管理器里打开安装目录 */
  openAnyDocFolder(): void;
  installAnyDoc(): Promise<void>;
  /** 检查是否有新版本：有新版本就直接走安装流程升级 */
  checkAnyDocUpdate(): Promise<void>;
  /** 用一小段 CSV 试转一次，确认转换器可用 */
  testAnyDocRuntime(): Promise<void>;
  uninstallAnyDoc(): void;
}

/** 下载速度文案：>= 1MB/s 用 MB，否则用 KB */
function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "0 KB/s";
  return bytesPerSecond >= 1048576
    ? `${(bytesPerSecond / 1048576).toFixed(1)} MB/s`
    : `${Math.round(bytesPerSecond / 1024)} KB/s`;
}

export function createAnyToMdState(ctx: SettingsContext): AnyToMdState {
  const plugin = ctx.plugin;
  // 下载进度回调很密集，节流后再写进响应式状态，避免面板跟着刷新卡顿
  let lastProgressAt = 0;

  const status = () => anydocStatus(plugin.app, plugin.manifest);

  return {
    anyToMdEnabled: plugin.settings.anyToMd?.enabled !== false,
    anydocRuntimeId: "anydoc",
    anydocInstalled: false,
    anydocSupported: true,
    anydocStatusText: "尚未检测",
    anydocBusy: false,
    anydocProgressVisible: false,
    anydocProgressStyle: "width: 0%",
    anydocProgressText: "",

    refreshAnyDoc(this: AnyToMdState): void {
      const current = status();
      this.anydocInstalled = current.state === "installed";
      this.anydocSupported = current.state !== "unsupported";
      this.anydocStatusText = current.detail;
    },

    persistAnyToMd(this: AnyToMdState): void {
      plugin.settings.anyToMd = { enabled: this.anyToMdEnabled };
      void plugin.saveSettings();
    },

    openAnyDocFolder(): void {
      void openAnyDocDirectory(plugin.app, plugin.manifest).catch((error) => {
        new Notice(`无法打开安装目录：${errorMessage(error)}`, 8000);
      });
    },

    /** 下载并安装（已安装时即「重新安装」） */
    async installAnyDoc(this: AnyToMdState): Promise<void> {
      if (this.anydocBusy) return;

      const current = status();
      if (current.state === "unsupported") {
        new Notice(current.detail, 6000);
        return;
      }

      this.anydocBusy = true;
      this.anydocProgressVisible = true;
      this.anydocProgressText = "准备下载…";
      this.anydocProgressStyle = "width: 0%";

      // 进度回调很密集，这里同时节流并算出瞬时速度（用户能一眼看出是不是网速问题）
      let lastLoaded = 0;
      lastProgressAt = 0;
      let speedText = "";

      try {
        const result = await installConverter(plugin.app, plugin.manifest, {
          onProgress: (progress) => {
            const now = Date.now();
            const elapsed = now - lastProgressAt;
            if (lastProgressAt > 0 && elapsed < 120) return;
            if (lastProgressAt > 0 && elapsed > 0) {
              speedText = ` · ${formatSpeed(((progress.loaded - lastLoaded) * 1000) / elapsed)}`;
            }
            lastProgressAt = now;
            lastLoaded = progress.loaded;
            const loadedMb = (progress.loaded / 1048576).toFixed(1);
            if (progress.total > 0) {
              const percent = Math.min(100, Math.round((progress.loaded / progress.total) * 100));
              this.anydocProgressStyle = `width: ${percent}%`;
              this.anydocProgressText = `已下载 ${loadedMb} / ${(
                progress.total / 1048576
              ).toFixed(1)} MB（${percent}%）${speedText}`;
            } else {
              this.anydocProgressText = `已下载 ${loadedMb} MB${speedText}`;
            }
          },
        });
        this.anydocProgressStyle = "width: 100%";
        this.anydocProgressText = result.detail;
        new Notice(`AnyToMd 转换器已就绪：${result.detail}`, 5000);
      } catch (error) {
        const message = errorMessage(error);
        this.anydocProgressText = `安装失败：${message}`;
        new Notice(`AnyToMd 转换器安装失败：${message}`, 12000);
      } finally {
        this.anydocBusy = false;
        this.refreshAnyDoc();
      }
    },

    /** 检查更新：已最新只提示，有新版本直接走安装流程升级 */
    async checkAnyDocUpdate(this: AnyToMdState): Promise<void> {
      if (this.anydocBusy) return;

      const current = status();
      if (current.state === "unsupported") {
        new Notice(current.detail, 6000);
        return;
      }
      if (current.state !== "installed") {
        new Notice("请先下载 AnyToMd 转换器", 5000);
        return;
      }

      this.anydocBusy = true;
      this.anydocProgressVisible = true;
      this.anydocProgressStyle = "width: 30%";
      this.anydocProgressText = "正在检查更新…";

      let upgrade = false;
      try {
        const result = await checkUpdate(plugin.app, plugin.manifest);
        if (result.hasUpdate) {
          upgrade = true;
          this.anydocProgressVisible = false;
          this.anydocProgressText = "";
          new Notice(
            `发现新版本 v${result.latest}（当前 v${result.current}），开始升级…`,
            5000,
          );
        } else {
          this.anydocProgressStyle = "width: 100%";
          this.anydocProgressText = `已是最新 v${result.current}`;
          new Notice(`AnyToMd 转换器已是最新 v${result.current}`, 4000);
        }
      } catch (error) {
        const message = errorMessage(error);
        this.anydocProgressText = `检查更新失败：${message}`;
        new Notice(`检查更新失败：${message}`, 12000);
      } finally {
        this.anydocBusy = false;
        this.refreshAnyDoc();
      }

      // 放在 finally 之后：installAnyDoc 自己也有忙碌守卫，必须先解除占用
      if (upgrade) await this.installAnyDoc();
    },

    /** 测试转换：用一小段 CSV 走一遍已装的 .node */
    async testAnyDocRuntime(this: AnyToMdState): Promise<void> {
      if (this.anydocBusy) return;

      const current = status();
      if (current.state === "unsupported") {
        new Notice(current.detail, 6000);
        return;
      }
      if (current.state !== "installed") {
        new Notice("请先下载 AnyToMd 转换器", 5000);
        return;
      }

      this.anydocBusy = true;
      this.anydocProgressVisible = true;
      this.anydocProgressStyle = "width: 30%";
      this.anydocProgressText = "正在测试转换…";

      try {
        const message = await testAnyDoc(plugin.app, plugin.manifest);
        this.anydocProgressStyle = "width: 100%";
        this.anydocProgressText = message;
        new Notice(message, 5000);
      } catch (error) {
        const message = errorMessage(error);
        this.anydocProgressText = `测试失败：${message}`;
        new Notice(`AnyToMd 测试失败：${message}`, 12000);
      } finally {
        this.anydocBusy = false;
        this.refreshAnyDoc();
      }
    },

    /** 删除整个 bin/anydoc/ 目录 */
    uninstallAnyDoc(this: AnyToMdState): void {
      if (this.anydocBusy) return;

      this.anydocBusy = true;
      void removeConverter(plugin.app, plugin.manifest)
        .then(() => {
          this.anydocProgressVisible = false;
          this.anydocProgressText = "";
          new Notice("已移除 AnyToMd 转换器", 3000);
        })
        .catch((error) => {
          new Notice(`移除 AnyToMd 转换器失败：${errorMessage(error)}`, 10000);
        })
        .finally(() => {
          this.anydocBusy = false;
          this.refreshAnyDoc();
        });
    },
  };
}
