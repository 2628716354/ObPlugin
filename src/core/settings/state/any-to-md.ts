/**
 * 「AnyToMd」卡片状态分片：两个转换器运行时的检测、勾选、下载进度、重装与移除，
 * 以及 AI 打分的开关与分数线。
 *
 * 交互与 Wiki 卡片的 ACP 运行时块一致：状态文案 + 进度条 + 动作按钮；
 * 安装/卸载的异步过程在闭包里共享，不把瞬时量放进 Alpine 响应式状态。
 * 进度条两个转换器共用一份（`anydocProgress*`，与 ACP 的 `runtimeProgress*` 区分）。
 */

import {
  converterById,
  converterList,
  normalizeConverterIds,
} from "../../../features/any-to-md/converters";
import {
  checkConverterUpdate as checkUpdate,
  converterInstallDir,
  converterStatus,
  doclingModelsStatus,
  installConverter as installRuntime,
  installDoclingModels as installModels,
  openConverterDirectory as openDirectory,
  testConverter as runTest,
  uninstallConverter as removeConverter,
} from "../../../features/any-to-md/runtime";
import type { DownloadProgress } from "../../../features/wiki/runtime/download";
import { errorMessage } from "../../errors";
import { confirmAction } from "../../ui/confirm-modal";
import type { SettingsContext } from "./types";

import { Notice } from "../../ui/notice";
/** 一个转换器在卡片上的状态字段 */
export interface ConverterRowState {
  /** 是否已装好；卡片据此切换「下载 / 重新安装 + 移除」 */
  installed: boolean;
  /** 当前平台是否有对应运行时（移动端 / 不支持的架构为 false） */
  supported: boolean;
  busy: boolean;
  /** PDF 模型是否就绪（只有 docling 用得上；anydoc 恒为 true） */
  modelsReady: boolean;
  /** 状态文案：未安装 / 已安装 v2.100.1 / 当前平台不支持 */
  statusText: string;
}

export interface AnyToMdState {
  /** 是否启用右键转换（与 ACP 的启用开关同构，关闭后右键菜单不再出现） */
  anyToMdEnabled: boolean;
  /** 参与转换的转换器（持久化到 settings.anyToMd.converters，顺序即尝试顺序） */
  converterIds: string[];
  /** AI 打分开关（关掉则用第一个成功的转换结果，不消耗 token） */
  anyToMdAiEnabled: boolean;
  /** 达标分数线（数字输入框绑定值可能是字符串） */
  anyToMdAiThreshold: number | string;
  anydoc: ConverterRowState;
  docling: ConverterRowState;
  anydocProgressVisible: boolean;
  anydocProgressStyle: string;
  anydocProgressText: string;
  /** 重新检测两个转换器的安装状态 */
  refreshConverters(): void;
  /** 保存「启用右键转换」、勾选的转换器与 AI 打分并即时生效（右键菜单每次弹都读设置，无需重挂） */
  persistAnyToMd(): void;
  /** 在系统文件管理器里打开安装目录 */
  openConverterFolder(id: string): void;
  installConverter(id: string): Promise<void>;
  /** 检查是否有新版本：有新版本就直接走安装流程升级 */
  checkConverterUpdate(id: string): Promise<void>;
  /** 自检：anydoc 试转一段 CSV、docling 跑 --version */
  testConverterRuntime(id: string): Promise<void>;
  /** 下载 docling 的 PDF 模型（扫描件才需要；数字版 PDF 不用） */
  installDoclingModels(): Promise<void>;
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

/**
 * 下载进度 → 进度条宽度 + 文案（转换器安装与 PDF 模型下载共用）。
 * 进度回调很密集，这里同时节流并算出瞬时速度（用户能一眼看出是不是网速问题）。
 */
function progressReporter(
  setStyle: (style: string) => void,
  setText: (text: string) => void,
): (progress: DownloadProgress) => void {
  let lastLoaded = 0;
  let lastProgressAt = 0;
  let speedText = "";

  return (progress: DownloadProgress): void => {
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
      setStyle(`width: ${percent}%`);
      setText(
        `已下载 ${loadedMb} / ${(progress.total / 1048576).toFixed(1)} MB（${percent}%）${speedText}`,
      );
    } else {
      setText(`已下载 ${loadedMb} MB${speedText}`);
    }
  };
}

/** 分数线夹到 1~10 的整数（空串 / 乱输入回落到默认 7） */
function normalizeThreshold(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  if (!Number.isFinite(numeric)) return 7;
  return Math.min(10, Math.max(1, Math.round(numeric)));
}

export function createAnyToMdState(ctx: SettingsContext): AnyToMdState {
  const plugin = ctx.plugin;

  return {
    anyToMdEnabled: plugin.settings.anyToMd?.enabled !== false,
    converterIds: normalizeConverterIds(plugin.settings.anyToMd?.converters),
    anyToMdAiEnabled: plugin.settings.anyToMd?.ai?.enabled !== false,
    anyToMdAiThreshold: plugin.settings.anyToMd?.ai?.threshold ?? 7,
    anydoc: { installed: false, supported: true, busy: false, modelsReady: true, statusText: "尚未检测" },
    docling: { installed: false, supported: true, busy: false, modelsReady: false, statusText: "尚未检测" },
    anydocProgressVisible: false,
    anydocProgressStyle: "width: 0%",
    anydocProgressText: "",

    refreshConverters(this: AnyToMdState): void {
      for (const converter of converterList()) {
        const current = converterStatus(plugin.app, plugin.manifest, converter.id);
        const target = rowOf(this, converter.id);
        target.installed = current.state === "installed";
        target.supported = current.state !== "unsupported";
        target.modelsReady = true;
        target.statusText = current.detail;

        // docling 的 PDF 模型是可选件：状态里直接标出来，别让用户猜扫描件为什么转不了
        if (converter.id === "docling" && target.installed) {
          const models = doclingModelsStatus(plugin.app, plugin.manifest, converter);
          target.modelsReady = models.ready;
          target.statusText = `${current.detail} · ${
            models.ready
              ? "含 PDF 模型"
              : "无 PDF 模型（PDF 只读文字层，表格/代码顺序可能错乱）"
          }`;
        }
      }
    },

    persistAnyToMd(this: AnyToMdState): void {
      const converters = normalizeConverterIds(this.converterIds);
      // 勾选框允许把最后一个也取消掉：这里回填规整结果，界面与设置保持一致（至少留一个）
      this.converterIds = converters;
      const threshold = normalizeThreshold(this.anyToMdAiThreshold);
      this.anyToMdAiThreshold = threshold;
      plugin.settings.anyToMd = {
        enabled: this.anyToMdEnabled,
        converters,
        ai: { enabled: this.anyToMdAiEnabled, threshold },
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

      try {
        const result = await installRuntime(plugin.app, plugin.manifest, converter.id, {
          onProgress: progressReporter(
            (style) => (this.anydocProgressStyle = style),
            (text) => (this.anydocProgressText = text),
          ),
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

    /** 下载 docling 的 PDF 模型（几百 MB，必须由用户手动触发） */
    async installDoclingModels(this: AnyToMdState): Promise<void> {
      const target = rowOf(this, "docling");
      if (target.busy) return;

      const current = converterStatus(plugin.app, plugin.manifest, "docling");
      if (current.state !== "installed") {
        new Notice("请先下载 docling.rs 转换器，再下载 PDF 模型", 6000);
        return;
      }

      target.busy = true;
      this.anydocProgressVisible = true;
      this.anydocProgressText = "正在获取模型清单…";
      this.anydocProgressStyle = "width: 0%";

      try {
        const result = await installModels(plugin.app, plugin.manifest, {
          onProgress: progressReporter(
            (style) => (this.anydocProgressStyle = style),
            (text) => (this.anydocProgressText = text),
          ),
        });
        const totalMb = (result.totalBytes / 1048576).toFixed(0);
        this.anydocProgressStyle = "width: 100%";
        this.anydocProgressText =
          result.downloaded > 0
            ? `PDF 模型已就绪（共 ${totalMb} MB）`
            : `PDF 模型已存在，无需下载（共 ${totalMb} MB）`;
        new Notice(
          result.downloaded > 0
            ? `docling.rs 的 PDF 模型已就绪（共 ${totalMb} MB），扫描件 PDF 也能转换了`
            : `docling.rs 的 PDF 模型已是最新（共 ${totalMb} MB）`,
          6000,
        );
      } catch (error) {
        const message = errorMessage(error);
        this.anydocProgressText = `模型下载失败：${message}`;
        new Notice(
          `PDF 模型下载失败：${message}\n已下载的文件会保留，重试时只补缺的部分`,
          15000,
        );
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
