/**
 * 设置面板：显示当前版本，提供「检查更新」与启动自动检查。
 * 版本信息来自 GitHub Releases（与 BRAT 使用的是同一个来源）。
 */
import { App, PluginSettingTab, Setting, requestUrl } from "obsidian";
import type ObPluginPlugin from "./main";

const RELEASE_API = "https://api.github.com/repos/2628716354/ObPlugin/releases/latest";

export interface ObPluginSettings {
  /** 启动时自动检查 GitHub 新版本 */
  autoCheckUpdates: boolean;
}

export const DEFAULT_SETTINGS: ObPluginSettings = {
  autoCheckUpdates: true,
};

export interface UpdateCheckResult {
  state: "latest" | "update" | "error";
  latest?: string;
  message?: string;
}

/** 读取 GitHub 最新 Release 的版本号（去掉 v 前缀），失败时抛出异常 */
export async function fetchLatestVersion(): Promise<string> {
  const response = await requestUrl({
    url: RELEASE_API,
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "obplugin-version-check",
    },
    throw: false,
  });
  if (response.status !== 200) {
    throw new Error(`GitHub 返回 ${response.status}`);
  }
  const tag = (response.json as { tag_name?: string } | undefined)?.tag_name ?? "";
  return tag.replace(/^v/i, "").trim();
}

/** 语义化版本比较：a > b 返回正数 */
export function compareVersion(a: string, b: string): number {
  const pa = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export class ObPluginSettingTab extends PluginSettingTab {
  private readonly plugin: ObPluginPlugin;
  private statusEl?: HTMLElement;

  constructor(app: App, plugin: ObPluginPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    const currentVersion = this.plugin.manifest.version;

    containerEl.createEl("h2", { text: "ObPlugin 插件工具箱" });
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: `当前版本：${currentVersion}`,
    });

    new Setting(containerEl)
      .setName("启动时自动检查更新")
      .setDesc("检测到 GitHub 有新版本时弹窗提示，更新动作仍通过 BRAT 完成")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoCheckUpdates).onChange(async (value) => {
          this.plugin.settings.autoCheckUpdates = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("检查更新")
      .setDesc("从 GitHub 读取最新 Release 版本号")
      .addButton((button) =>
        button.setButtonText("检查").onClick(async () => {
          await this.runCheck();
        }),
      );

    this.statusEl = containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "",
    });
  }

  private async runCheck(): Promise<void> {
    const currentVersion = this.plugin.manifest.version;
    this.statusEl?.setText("正在检查…");
    const result = await this.plugin.checkForUpdates(false);
    this.statusEl?.setText(describeResult(result, currentVersion));
  }
}

/** 把检查结果转成面板上的提示文本 */
export function describeResult(result: UpdateCheckResult, currentVersion: string): string {
  if (result.state === "update") {
    return `发现新版本 ${result.latest}（当前 ${currentVersion}），可在 BRAT 中更新`;
  }
  if (result.state === "latest") {
    return `已是最新版本（${currentVersion}）`;
  }
  return `检查失败：${result.message ?? "未知错误"}`;
}
