/**
 * 「AnyToMd」卡片状态分片：两个转换器运行时的检测、单选、下载进度、重装与移除。
 *
 * 交互与 Wiki 卡片的 ACP 运行时块一致：状态文案 + 进度条 + 动作按钮；
 * 安装/卸载的异步过程在闭包里共享，不把瞬时量放进 Alpine 响应式状态。
 * 进度条两个转换器共用一份（`anydocProgress*`，与 ACP 的 `runtimeProgress*` 区分）。
 */
import { Notice } from "obsidian";
import { converterById, converterList, normalizeConverterId } from "../../../features/any-to-md/converters";
import {
  checkConverterUpdate as checkUpdate,
  converterInstallDir,
  converterStatus,
  installConverter as installRuntime,
  openConverterDirectory as openDirectory,
  testConverter as runTest,
  uninstallConverter as removeConverter,
} from "../../../features/any-to-md/runtime";
import { errorMessage } from "../../errors";
import { confirmAction } from "../../ui/confirm-modal";
import type { SettingsContext } from "./types";

/** 一个转换器在卡片上的状态字段 */
export interface ConverterRowState {
  /** 是否已装好；卡片据此切换「下载 / 重新安装 + 移除」 */
  installed: boolean;
  /** 当前平台是否有对应运行时（移动端 / 不支持的架构为 false） */
  supported: boolean;
  busy: boolean;
  /** 状态文案：未安装 / 已安装 v2.100.1 / 当前平台不支持 */
  statusText: string;
}

export interface AnyToMdState {
  /** 是否启用右键转换（与 ACP 的启用开关同构，关闭后右键菜单不再出现） */
  anyToMdEnabled: boolean;
  /** 右键用哪个转换器（持久化到 settings.anyToMd.converter） */
  converterId: string;
  anydoc: ConverterRowState;
  docling: ConverterRowState;
  anydocProgressVisible: boolean;
  anydocProgressStyle: string;
  anydocProgressText: string;
  /** 重新检测两个转换器的安装状态 */
  refreshConverters(): void;
  /** 保存「启用右键转换」与选中的转换器并即时生效（右键菜单每次弹都读设置，无需重挂） */
  persistAnyToMd(): void;
  /** 在系统文件管理器里打开安装目录 */
  openConverterFolder(id: string): void;
  installConverter(id: string): Promise<void>;
  /** 检查是否有新版本：有新版本就直接走安装流程升级 */
  checkConverterUpdate(id: string): Promise<void>;
  /** 自检：anydoc 试转一段 CSV、docling 跑 --version */
  testConverterRuntime(id: string): Promise<void>;
  uninstallConverter(id: string): void;
  /** 二次确认之后的真正删除 */
  removeConverterNow(id: string): void;
}

/** 取某个转换器对应的状态字段（Alpine 里两类行共用同一套动作） */
function rowOf(state: AnyToMdState, id: string): ConverterRowState {
  return converterById(id).id === "docling" ? state.docling : state.anydoc;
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

  return {
    anyToMdEnabled: plugin.settings.anyToMd?.enabled !== false,
    converterId: normalizeConverterId(plugin.settings.anyToMd?.converter),
    anydoc: { installed: false, supported: true, busy: false, statusText: "尚未检测" },
    docling: { installed: false, supported: true, busy: false, statusText: "尚未检测" },
    anydocProgressVisible: false,
    anydocProgressStyle: "width: 0%",
    anydocProgressText: "",

    refreshConverters(this: AnyToMdState): void {
      for (const converter of converterList()) {
        const current = converterStatus(plugin.app, plugin.manifest, converter.id);
        const target = rowOf(this, converter.id);
        target.installed = current.state === "installed";
        target.supported = current.state !== "unsupported";
        target.statusText = current.detail;
      }
    },

    persistAnyToMd(this: AnyToMdState): void {
      plugin.settings.anyToMd = {
        enabled: this.anyToMdEnabled,
        converter: normalizeConverterId(this.converterId),
      };
      void plugin.saveSettings();
    },

    openConverterFolder(this: AnyToMdState, id: string): void {
      void openDirectory(plugin.app, plugin.manifest, converterById(id).id).catch((error) => {
        new Notice(`无法打开安装目录：${errorMessage(error)}`, 8000);
      });
    },

    /** 下载并安装（已安装时即「重新安装」） */
    async installConverter(this: AnyToMdState, id: string): Promise<void> {
      const converter = converterById(id);
      const target = rowOf(this, id);
      if (target.busy) return;

      const current = converterStatus(plugin.app, plugin.manifest, converter.id);
      if (current.state === "unsupported") {
        new Notice(current.detail, 6000);
        return;
      }

      target.busy = true;
      this.anydocProgressVisible = true;
      this.anydocProgressText = "准备下载…";
      this.anydocProgressStyle = "width: 0%";

      // 进度回调很密集，这里同时节流并算出瞬时速度（用户能一眼看出是不是网速问题）
      let lastLoaded = 0;
      let lastProgressAt = 0;
      let speedText = "";

      try {
        const result = await installRuntime(plugin.app, plugin.manifest, converter.id, {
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
        new Notice(`AnyToMd 转换器（${converter.name}）已就绪：${result.detail}`, 5000);
      } catch (error) {
        const message = errorMessage(error);
        this.anydocProgressText = `安装失败：${message}`;
        new Notice(`AnyToMd 转换器（${converter.name}）安装失败：${message}`, 12000);
      } finally {
        target.busy = false;
        this.refreshConverters();
      }
    },

    /** 检查更新：已最新只提示，有新版本直接走安装流程升级 */
    async checkConverterUpdate(this: AnyToMdState, id: string): Promise<void> {
      const converter = converterById(id);
      const target = rowOf(this, id);
      if (target.busy) return;

      const current = converterStatus(plugin.app, plugin.manifest, converter.id);
      if (current.state === "unsupported") {
        new Notice(current.detail, 6000);
        return;
      }
      if (current.state !== "installed") {
        new Notice(`请先下载 ${converter.name} 转换器`, 5000);
        return;
      }

      target.busy = true;
      this.anydocProgressVisible = true;
      this.anydocProgressStyle = "width: 30%";
      this.anydocProgressText = "正在检查更新…";

      let upgrade = false;
      try {
        const result = await checkUpdate(plugin.app, plugin.manifest, converter.id);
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
          new Notice(`${converter.name} 转换器已是最新 v${result.current}`, 4000);
        }
      } catch (error) {
        const message = errorMessage(error);
        this.anydocProgressText = `检查更新失败：${message}`;
        new Notice(`检查更新失败：${message}`, 12000);
      } finally {
        target.busy = false;
        this.refreshConverters();
      }

      // 放在 finally 之后：installConverter 自己也有忙碌守卫，必须先解除占用
      if (upgrade) await this.installConverter(converter.id);
    },

    /** 自检：anydoc 试转一段 CSV，docling 跑 --version */
    async testConverterRuntime(this: AnyToMdState, id: string): Promise<void> {
      const converter = converterById(id);
      const target = rowOf(this, id);
      if (target.busy) return;

      const current = converterStatus(plugin.app, plugin.manifest, converter.id);
      if (current.state === "unsupported") {
        new Notice(current.detail, 6000);
        return;
      }
      if (current.state !== "installed") {
        new Notice(`请先下载 ${converter.name} 转换器`, 5000);
        return;
      }

      target.busy = true;
      this.anydocProgressVisible = true;
      this.anydocProgressStyle = "width: 30%";
      this.anydocProgressText = "正在测试转换器…";

      try {
        const result = await runTest(plugin.app, plugin.manifest, converter.id);
        this.anydocProgressStyle = "width: 100%";
        this.anydocProgressText = result;
        new Notice(`${converter.name}：${result}`, 5000);
      } catch (error) {
        const message = errorMessage(error);
        this.anydocProgressText = `测试失败：${message}`;
        new Notice(`AnyToMd 测试失败：${message}`, 12000);
      } finally {
        target.busy = false;
        this.refreshConverters();
      }
    },

    /** 删除整个安装目录（先二次确认） */
    uninstallConverter(this: AnyToMdState, id: string): void {
      const converter = converterById(id);
      const target = rowOf(this, id);
      if (target.busy) return;

      confirmAction(plugin.app, {
        title: `移除 ${converter.name} 转换器`,
        message: `将删除整个运行时目录，之后需要重新下载才能再转换。\n目录：${converterInstallDir(plugin.app, plugin.manifest, converter) ?? "未知"}`,
        cta: "移除",
        onConfirm: () => this.removeConverterNow(id),
      });
    },

    /** 确认之后真正删除 */
    removeConverterNow(this: AnyToMdState, id: string): void {
      const converter = converterById(id);
      const target = rowOf(this, id);
      target.busy = true;
      void removeConverter(plugin.app, plugin.manifest, converter.id)
        .then(() => {
          this.anydocProgressVisible = false;
          this.anydocProgressText = "";
          new Notice(`已移除 ${converter.name} 转换器`, 3000);
        })
        .catch((error) => {
          new Notice(`移除 ${converter.name} 转换器失败：${errorMessage(error)}`, 10000);
        })
        .finally(() => {
          target.busy = false;
          this.refreshConverters();
        });
    },
  };
}
