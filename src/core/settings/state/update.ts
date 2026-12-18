/**
 * 版本检查与自更新（hero 区域的状态与按钮）。
 */

import { installRelease, reloadPlugin } from "../../updater";
import { errorMessage } from "../../errors";
import type { SettingsContext } from "./types";

import { Notice } from "../../ui/notice";
export interface UpdateState {
  /** 当前版本号徽标 */
  badge: string;
  autoCheck: boolean;
  busy: boolean;
  statusText: string;
  statusState: "idle" | "checking" | "ok" | "update" | "error";
  /** 检查到的新版本号，没有则为空 */
  latest: string;
  check(): Promise<void>;
  update(): Promise<void>;
  primaryAction(): Promise<void>;
}

export function createUpdateState(ctx: SettingsContext): UpdateState {
  const plugin = ctx.plugin;
  const currentVersion = plugin.manifest.version;

  return {
    badge: `v${currentVersion}`,
    autoCheck: plugin.settings.autoCheckUpdates,
    busy: false,
    statusText: "尚未检查更新",
    statusState: "idle",
    latest: "",

    async check(this: UpdateState): Promise<void> {
      if (this.busy) return;
      this.busy = true;
      this.statusState = "checking";
      this.statusText = "正在检查…";
      this.latest = "";

      // 面板里是用户主动触发，传 false 让「已是最新 / 检查失败」可见
      const result = await plugin.checkForUpdates(false);

      this.busy = false;
      if (result.state === "update") {
        this.latest = result.latest ?? "";
        this.statusState = "update";
        this.statusText = `发现新版本 ${result.latest}（当前 ${currentVersion}）`;
      } else if (result.state === "latest") {
        this.statusState = "ok";
        this.statusText = `已是最新版本（${currentVersion}）`;
      } else {
        this.statusState = "error";
        this.statusText = `检查失败：${result.message ?? "未知错误"}`;
      }
    },

    async update(this: UpdateState): Promise<void> {
      if (this.busy || !this.latest) return;
      this.busy = true;
      this.statusText = "正在下载更新…";

      try {
        await installRelease(plugin.app, plugin, this.latest, (progress) => {
          this.statusText = `正在下载 ${progress.file}（${progress.index}/${progress.total}）…`;
        });
        this.statusState = "ok";
        this.statusText = `已更新到 ${this.latest}，正在重新加载插件…`;
        new Notice(`ObPlugin 已更新到 ${this.latest}，正在重新加载插件…`, 3000);
        // 等文件写入稳定后只重载本插件，不重启整个 Obsidian
        window.setTimeout(() => {
          // 热重载若未真正发生，按钮必须可再次点击，否则会永久禁用
          this.busy = false;
          void reloadPlugin(plugin.app, plugin);
        }, 600);
      } catch (error) {
        this.busy = false;
        const message = errorMessage(error);
        this.statusState = "error";
        this.statusText = `更新失败：${message}`;
        new Notice(`ObPlugin 更新失败：${message}`, 8000);
      }
    },

    async primaryAction(this: UpdateState): Promise<void> {
      await this.check();
      // 检查到新版本就直接更新，无需二次点击
      if (this.statusState === "update") {
        await this.update();
      }
    },
  };
}
