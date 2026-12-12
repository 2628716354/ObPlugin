/**
 * 「AnyToMd」卡片状态分片：转化器运行时的检测、下载进度、重装与移除。
 *
 * 交互与 Wiki 卡片的 ACP 运行时块一致：状态文案 + 进度条 + 动作按钮；
 * 安装/卸载的异步过程在闭包里共享，不把瞬时量放进 Alpine 响应式状态。
 */
import { Notice } from "obsidian";
import {
  anydocStatus,
  installAnyDoc as installConverter,
  uninstallAnyDoc as removeConverter,
} from "../../../features/any-to-md/runtime";
import { errorMessage } from "../../errors";
import type { SettingsContext } from "./types";

export interface AnyToMdState {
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
  installAnyDoc(): Promise<void>;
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
