/**
 * Wiki 维护卡片的 ACP 运行时区：启用开关、运行时选择、安装 / 测试 / 卸载 / 打开目录。
 */

import { getRuntimeDefinition } from "../../../features/wiki/runtime/agent";
import {
  checkRuntimeUpdate as checkUpdate,
  getRuntimeStatus,
  installRuntime,
  openRuntimeDirectory,
  testRuntime,
  uninstallRuntime,
} from "../../../features/wiki/runtime/runtime";
import { errorMessage } from "../../errors";
import { confirmAction } from "../../ui/confirm-modal";
import type { SettingsContext } from "./types";

import { Notice } from "../../ui/notice";
export interface RuntimeState {
  /** LLM：全局策略与 ACP 运行时状态 */
  acpEnabled: boolean;
  runtimeId: string;
  runtimeReady: boolean;
  runtimeBusy: boolean;
  claudeInstalled: boolean;
  claudeStatusText: string;
  dshInstalled: boolean;
  dshManaged: boolean;
  dshStatusText: string;
  runtimeProgressVisible: boolean;
  runtimeProgressStyle: string;
  runtimeProgressText: string;
  runtimeCanCancel: boolean;
  persistAcpMode(): Promise<void>;
  persistRuntime(): Promise<void>;
  refreshRuntimes(): void;
  startInstall(id: string, force?: boolean): Promise<void>;
  runTest(id: string): Promise<void>;
  removeRuntime(id: string): void;
  /** 按运行时 id 操作，卡片 HTML 由数据生成，不再为每个运行时写一套转发方法 */
  installRuntime(id: string): Promise<void>;
  testRuntime(id: string): Promise<void>;
  /** 检查是否有新版本：有新版直接走安装流程升级 */
  checkRuntimeUpdate(id: string): Promise<void>;
  uninstallRuntime(id: string): void;
  /** 二次确认之后的真正卸载 */
  removeRuntimeNow(id: string): void;
  openRuntimeFolder(id: string): void;
  openFolder(id: string): Promise<void>;
  cancelRuntime(): void;
}

export function createRuntimeState(ctx: SettingsContext): RuntimeState {
  const plugin = ctx.plugin;
  // 运行时安装/取消在闭包里共享，避免把 AbortController 放进 Alpine 响应式状态
  let activeAbort: AbortController | null = null;
  let lastProgressAt = 0;

  return {
    acpEnabled: plugin.settings.llm.mode === "acp",
    runtimeId: plugin.settings.llm.runtimeId,
    runtimeReady: false,
    runtimeBusy: false,
    claudeInstalled: false,
    claudeStatusText: "尚未检测",
    dshInstalled: false,
    dshManaged: false,
    dshStatusText: "尚未检测",
    runtimeProgressVisible: false,
    runtimeProgressStyle: "width: 0%",
    runtimeProgressText: "",
    runtimeCanCancel: false,

    /** 启用/关闭 ACP；未安装时也允许先打开，便于进入列表安装 */
    async persistAcpMode(this: RuntimeState): Promise<void> {
      plugin.settings.llm.mode = this.acpEnabled ? "acp" : "api";
      await plugin.saveSettings();
      new Notice(
        this.acpEnabled
          ? "已启用 ACP 代理，请安装并选择一个运行时"
          : "已切换为 API 直连",
        3000,
      );
    },

    /** 切换当前运行时 */
    async persistRuntime(this: RuntimeState): Promise<void> {
      plugin.settings.llm.runtimeId = this.runtimeId;
      await plugin.saveSettings();
      this.refreshRuntimes();
    },

    /** 刷新两个可安装运行时的状态 */
    refreshRuntimes(this: RuntimeState): void {
      const claude = getRuntimeStatus("claude-code");
      this.claudeInstalled = claude.state === "installed";
      this.claudeStatusText = claude.detail;

      const dsh = getRuntimeStatus("deepseek-harness");
      this.dshInstalled = dsh.state === "installed";
      this.dshManaged = dsh.source === "managed";
      this.dshStatusText = dsh.detail;

      this.runtimeReady = getRuntimeStatus(this.runtimeId).state === "installed";
    },

    /** 安装指定运行时，带下载进度；force 用于「检查更新」发现的升级（已安装也要重装） */
    async startInstall(this: RuntimeState, id: string, force = false): Promise<void> {
      if (this.runtimeBusy) return;

      const status = getRuntimeStatus(id);
      const label = getRuntimeDefinition(id)?.name ?? id;
      if (status.state === "installed" && !force) {
        new Notice(`${label} 已安装`);
        return;
      }
      if (status.state === "unsupported") {
        new Notice(status.detail);
        return;
      }

      this.runtimeBusy = true;
      this.runtimeProgressVisible = true;
      this.runtimeCanCancel = true;
      this.runtimeProgressText = "准备下载…";
      this.runtimeProgressStyle = "width: 0%";

      const controller = new AbortController();
      activeAbort = controller;

      try {
        const result = await installRuntime(id, {
          signal: controller.signal,
          onText: (text) => {
            this.runtimeProgressText = text;
          },
          onDownload: (progress) => {
            const now = Date.now();
            if (now - lastProgressAt < 120) return;
            lastProgressAt = now;
            const loadedMb = (progress.loaded / 1048576).toFixed(1);
            if (progress.total > 0) {
              const percent = Math.min(100, Math.round((progress.loaded / progress.total) * 100));
              this.runtimeProgressStyle = `width: ${percent}%`;
              this.runtimeProgressText = `已下载 ${loadedMb} / ${(
                progress.total / 1048576
              ).toFixed(1)} MB（${percent}%）`;
            } else {
              this.runtimeProgressText = `已下载 ${loadedMb} MB`;
            }
          },
        });
        this.runtimeProgressStyle = "width: 100%";
        this.runtimeProgressText = result.detail;
        new Notice(`${label} 安装完成：${result.detail}`, 5000);
      } catch (error) {
        const message = errorMessage(error);
        this.runtimeProgressText = controller.signal.aborted
          ? "已取消安装"
          : `安装失败：${message}`;
        new Notice(`${label} 安装失败：${message}`, 12000);
      } finally {
        activeAbort = null;
        this.runtimeBusy = false;
        this.runtimeCanCancel = false;
        this.refreshRuntimes();
      }
    },

    /** 启动一次 ACP 握手，验证运行时与凭证 */
    async runTest(this: RuntimeState, id: string): Promise<void> {
      if (this.runtimeBusy) return;

      const status = getRuntimeStatus(id);
      if (status.state !== "installed") {
        new Notice("请先安装该运行时");
        return;
      }

      this.runtimeBusy = true;
      this.runtimeProgressVisible = true;
      this.runtimeCanCancel = false;
      this.runtimeProgressText = "正在测试连接…";
      this.runtimeProgressStyle = "width: 30%";

      try {
        const message = await testRuntime({ ...plugin.settings.llm, runtimeId: id });
        this.runtimeProgressStyle = "width: 100%";
        this.runtimeProgressText = message;
        new Notice(message, 5000);
      } catch (error) {
        const message = errorMessage(error);
        this.runtimeProgressText = `测试连接失败：${message}`;
        new Notice(`测试连接失败：${message}`, 12000);
      } finally {
        this.runtimeBusy = false;
        this.refreshRuntimes();
      }
    },

    /** 卸载指定运行时（先二次确认） */
    removeRuntime(this: RuntimeState, id: string): void {
      if (this.runtimeBusy) return;
      if (getRuntimeStatus(id).state !== "installed") return;

      const name = getRuntimeDefinition(id)?.name ?? id;
      confirmAction(plugin.app, {
        title: `卸载 ${name} 运行时`,
        message: `将删除整个运行时目录，之后需要重新下载才能再次使用。\n已装版本：${getRuntimeStatus(id).version || "未知"}`,
        cta: "卸载",
        onConfirm: () => this.removeRuntimeNow(id),
      });
    },

    /** 二次确认之后的真正卸载 */
    removeRuntimeNow(this: RuntimeState, id: string): void {
      uninstallRuntime(id);
      this.runtimeProgressVisible = false;
      this.runtimeProgressText = "";
      this.refreshRuntimes();
      new Notice("已卸载运行时", 3000);
    },

    async installRuntime(this: RuntimeState, id: string): Promise<void> {
      await this.startInstall(id);
    },

    async testRuntime(this: RuntimeState, id: string): Promise<void> {
      await this.runTest(id);
    },

    /** 检查更新：有新版直接走安装流程升级，已最新 / 无法比较都给明确提示 */
    async checkRuntimeUpdate(this: RuntimeState, id: string): Promise<void> {
      if (this.runtimeBusy) return;

      const label = getRuntimeDefinition(id)?.name ?? id;
      if (getRuntimeStatus(id).state !== "installed") {
        new Notice(`${label} 尚未安装，请先安装`, 5000);
        return;
      }

      this.runtimeBusy = true;
      this.runtimeProgressVisible = true;
      this.runtimeCanCancel = false;
      this.runtimeProgressStyle = "width: 30%";
      this.runtimeProgressText = `正在检查 ${label} 更新…`;

      let upgrade = false;
      try {
        const result = checkUpdate(id);
        if (result.hasUpdate) {
          upgrade = true;
          this.runtimeProgressVisible = false;
          this.runtimeProgressText = "";
          new Notice(
            `发现新版本 v${result.latest}（当前 v${result.current}），开始升级…`,
            5000,
          );
        } else if (result.reason) {
          // 由官方客户端 / 系统安装的运行时插件升级不了，或者版本号认不出来
          this.runtimeProgressStyle = "width: 100%";
          this.runtimeProgressText = result.reason;
          new Notice(result.reason, 6000);
        } else {
          this.runtimeProgressStyle = "width: 100%";
          this.runtimeProgressText = `已是最新 v${result.current}`;
          new Notice(`${label} 已是最新 v${result.current}`, 4000);
        }
      } catch (error) {
        const message = errorMessage(error);
        this.runtimeProgressText = `检查更新失败：${message}`;
        new Notice(`检查更新失败：${message}`, 12000);
      } finally {
        // 升级走 startInstall，它有自己的忙碌守卫，必须先解除占用
        this.runtimeBusy = false;
        this.refreshRuntimes();
      }

      if (upgrade) await this.startInstall(id, true);
    },

    uninstallRuntime(this: RuntimeState, id: string): void {
      this.removeRuntime(id);
    },

    /** 在系统文件管理器中定位安装目录 */
    async openFolder(this: RuntimeState, id: string): Promise<void> {
      try {
        await openRuntimeDirectory(id);
      } catch (error) {
        const message = errorMessage(error);
        new Notice(`无法打开安装目录：${message}`, 8000);
      }
    },

    openRuntimeFolder(this: RuntimeState, id: string): void {
      void this.openFolder(id);
    },

    cancelRuntime(): void {
      activeAbort?.abort();
    },
  };
}
