/**
 * 设置面板：Alpine.js 管理交互状态，样式全部走 Obsidian 主题变量（自动适配亮/暗主题）。
 * 版本信息来自 GitHub Releases（与 BRAT 使用的是同一个来源）。
 */
import { App, Notice, PluginSettingTab, requestUrl } from "obsidian";
import Alpine from "@alpinejs/csp";
import type ObPluginPlugin from "./main";
import { installRelease, reloadPlugin } from "./updater";

const REPO = "2628716354/ObPlugin";
const GITEE_REPO = "goodzs/ObPlugin";
const RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;

/** 同名文件处理：overwrite 直接覆盖，rename 自动加 (1)、(2) */
export type ConflictMode = "overwrite" | "rename";

export interface ObPluginSettings {  /** 启动时自动检查 GitHub 新版本 */
  autoCheckUpdates: boolean;
  /** 默认导出目录（Vault 内相对路径或桌面端绝对路径），留空表示每次弹系统另存为 */
  exportFolder: string;
  /** 目录中存在同名文件时的处理方式 */
  conflictMode: ConflictMode;
  /** 上次成功检查更新的时间戳，用于限制启动时自动检查的频率 */
  lastCheckAt: number;
}

export const DEFAULT_SETTINGS: ObPluginSettings = {
  autoCheckUpdates: true,
  exportFolder: "",
  conflictMode: "overwrite",
  lastCheckAt: 0,
};

export interface UpdateCheckResult {
  state: "latest" | "update" | "error";
  latest?: string;
  message?: string;
}

/** 加时间戳尽量绕过 CDN 缓存（实测 jsDelivr 对 @main 仍可能返回旧文件，故检查逻辑改为多源取最大值） */
function cacheBuster(): string {
  return `?t=${Date.now()}`;
}

/** 从 jsDelivr（GitHub CDN）读 manifest：无接口限流，国内可直连 */
async function fetchVersionFromJsDelivr(): Promise<string> {
  const response = await requestUrl({
    url: `https://cdn.jsdelivr.net/gh/${REPO}@main/manifest.json${cacheBuster()}`,
    throw: false,
  });
  if (response.status !== 200) throw new Error(`jsDelivr 返回 ${response.status}`);

  const version = (response.json as { version?: string } | undefined)?.version ?? "";
  if (!version) throw new Error("jsDelivr manifest 缺少 version 字段");
  return version.trim();
}

/** 从 Gitee raw 读 main 分支 manifest（加时间戳避免 CDN 读到旧版本） */
async function fetchVersionFromGiteeRaw(): Promise<string> {
  const response = await requestUrl({
    url: `https://gitee.com/${GITEE_REPO}/raw/main/manifest.json${cacheBuster()}`,
    throw: false,
  });
  if (response.status !== 200) throw new Error(`Gitee raw 返回 ${response.status}`);

  const version = (response.json as { version?: string } | undefined)?.version ?? "";
  if (!version) throw new Error("Gitee manifest 缺少 version 字段");
  return version.trim();
}

/**
 * 从 Gitee API 读 main 分支 manifest 的版本号。
 * 不用 raw 地址是因为 raw 走 CDN 缓存，刚发版时会读到旧版本。
 */
async function fetchVersionFromGitee(): Promise<string> {
  const response = await requestUrl({
    url: `https://gitee.com/api/v5/repos/${GITEE_REPO}/contents/manifest.json?ref=main`,
    throw: false,
  });
  if (response.status !== 200) throw new Error(`Gitee 返回 ${response.status}`);

  const payload = response.json as { encoding?: string; content?: string } | undefined;
  if (!payload?.content) throw new Error("Gitee 响应缺少 content");

  const binary = atob(payload.content.replace(/\s/g, ""));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const text = new TextDecoder().decode(bytes);
  const version = (JSON.parse(text) as { version?: string }).version ?? "";
  if (!version) throw new Error("Gitee manifest 缺少 version 字段");
  return version.trim();
}

/** 从 GitHub Releases 读版本号 */
async function fetchVersionFromGithub(): Promise<string> {
  const response = await requestUrl({
    url: RELEASE_API,
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "obplugin-version-check",
    },
    throw: false,
  });
  if (response.status !== 200) {
    let detail = "";
    try {
      detail = (response.json as { message?: string } | undefined)?.message ?? "";
    } catch {
      detail = "";
    }
    throw new Error(`GitHub 返回 ${response.status}${detail ? `：${detail}` : ""}`);
  }
  const tag = (response.json as { tag_name?: string } | undefined)?.tag_name ?? "";
  return tag.replace(/^v/i, "").trim();
}

/** 单个版本源最多等 8 秒，避免某个 CDN / 接口挂起拖死整次检查 */
function withTimeout<T>(task: Promise<T>, ms = 8000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("请求超时")), ms);
    task.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 读取最新版本号：并发查询所有源，取其中最大的版本号。
 * 不能「第一个源成功就返回」——jsDelivr 对 @main/manifest.json 有 CDN 缓存，
 * 发版后仍会返回旧版本号（带时间戳也绕不过），会把更新检测一直卡在旧版本。
 * 多源取最大值后，只要任一源拿到新版本就能正常提示更新。
 */
export async function fetchLatestVersion(): Promise<string> {
  const errors: string[] = [];
  const sources = [
    fetchVersionFromJsDelivr,
    fetchVersionFromGiteeRaw,
    fetchVersionFromGitee,
    fetchVersionFromGithub,
  ];
  const results = await Promise.allSettled(sources.map((source) => withTimeout(source())));
  const versions: string[] = [];
  for (const result of results) {
    if (result.status === "fulfilled") {
      const version = result.value.trim();
      if (version) versions.push(version);
    } else {
      const raw = result.reason instanceof Error ? result.reason.message : String(result.reason);
      errors.push(/rate limit/i.test(raw) ? "接口限流" : raw);
    }
  }
  if (versions.length === 0) throw new Error(errors.join("；"));
  return versions.reduce((best, version) => (compareVersion(version, best) > 0 ? version : best));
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

/** 面板结构：静态模板，只有文本节点由 Alpine 绑定 */
const TEMPLATE = `
<div class="obplugin-root" x-data="obpluginSettings">
  <div class="obplugin-hero">
    <div class="obplugin-hero-top">
      <div class="obplugin-name">ObPlugin</div>
      <div class="obplugin-hero-meta">
        <a class="obplugin-link" href="https://gitee.com/${GITEE_REPO}" target="_blank" rel="noopener">Gitee</a>
        <span class="obplugin-sep">·</span>
        <a class="obplugin-link" href="https://github.com/${REPO}" target="_blank" rel="noopener">GitHub</a>
        <span class="obplugin-sep">·</span>
        <a class="obplugin-link" href="https://github.com/${REPO}/releases" target="_blank" rel="noopener">更新日志</a>
        <div class="obplugin-badge" x-text="badge"></div>
      </div>
    </div>
    <div class="obplugin-hero-desc">插件工具箱</div>

    <div class="obplugin-actions">
      <div class="obplugin-switch-group">
        <span class="obplugin-row-title">自动检查更新</span>
        <span class="obplugin-help" data-tip="启动时自动检查新版本，发现后弹窗提示，可在本面板内一键更新">?</span>
        <label class="obplugin-switch">
          <input type="checkbox" x-model="autoCheck" />
          <span class="obplugin-slider"></span>
        </label>
      </div>
      <button class="obplugin-btn" type="button" x-bind:disabled="busy" x-on:click="primaryAction">
        <span x-text="busy ? '处理中…' : '检查更新'"></span>
      </button>
    </div>

    <div class="obplugin-status" x-bind:data-state="statusState">
      <span class="obplugin-dot"></span>
      <span x-text="statusText"></span>
      <span class="obplugin-help obplugin-help--inline" data-tip="优先从 Gitee 读取版本号&#10;发现新版本可直接覆盖安装并重载插件">?</span>
    </div>
  </div>

  <div class="obplugin-card">
    <div class="obplugin-card-header">
      <div class="obplugin-card-head">
        <span class="obplugin-card-title">导出设置</span>
      </div>
      <div class="obplugin-card-desc">当前包含「导出当前笔记为 DOCX / PDF」</div>
    </div>

    <div class="obplugin-field">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">默认导出目录</span>
        <span class="obplugin-help" data-tip="支持 Vault 内相对路径，如 导出/DOCX&#10;支持桌面端绝对路径，如 D:\导出&#10;留空则每次弹出另存为对话框；目录不存在会自动创建">?</span>
      </div>
      <input
        class="obplugin-input"
        type="text"
        placeholder="留空 = 每次询问，例如：导出/DOCX 或 D:\导出"
        x-model="exportFolder"
        x-on:change="persistFolder"
      />
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">同名文件处理</span>
        <span class="obplugin-help" data-tip="覆盖：直接替换目录中的同名文件&#10;自动加序号：保留旧文件，新文件追加 (1)、(2)">?</span>
      </div>
      <div class="obplugin-dropdown" x-bind:data-open="conflictOpen" x-on:click.outside="closeConflictMenu">
        <button class="obplugin-dropdown-btn" type="button" x-on:click="toggleConflictMenu">
          <span x-show="conflictMode === 'overwrite'">覆盖</span>
          <span x-show="conflictMode !== 'overwrite'">自动加序号</span>
          <span class="obplugin-caret"></span>
        </button>
        <div class="obplugin-dropdown-menu" x-show="conflictOpen">
          <button
            type="button"
            class="obplugin-dropdown-item"
            x-bind:data-active="conflictMode === 'overwrite'"
            x-on:click="chooseConflict('overwrite')"
          >覆盖同名文件</button>
          <button
            type="button"
            class="obplugin-dropdown-item"
            x-bind:data-active="conflictMode === 'rename'"
            x-on:click="chooseConflict('rename')"
          >自动加序号 (1)、(2)</button>
        </div>
      </div>
    </div>
  </div>
</div>
`;

/** Alpine 组件状态 */
interface SettingsState {
  badge: string;
  autoCheck: boolean;
  busy: boolean;
  statusText: string;
  statusState: "idle" | "checking" | "ok" | "update" | "error";
  /** 检查到的新版本号，没有则为空 */
  latest: string;
  /** 默认导出目录（输入框绑定） */
  exportFolder: string;
  /** 同名文件处理方式（下拉框绑定） */
  conflictMode: ConflictMode;
  /** 自定义下拉菜单是否展开 */
  conflictOpen: boolean;
  $watch?(path: string, callback: (value: boolean) => void): void;
  init(): void;
  check(): Promise<void>;
  update(): Promise<void>;
  primaryAction(): Promise<void>;
  persistFolder(): Promise<void>;
  toggleConflictMenu(): void;
  closeConflictMenu(): void;
  chooseConflict(mode: string): Promise<void>;
}

export class ObPluginSettingTab extends PluginSettingTab {
  private readonly plugin: ObPluginPlugin;

  constructor(app: App, plugin: ObPluginPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    const root = containerEl.createDiv();
    root.innerHTML = TEMPLATE;

    // 每次 display 前重新注册，保证拿到最新的插件实例与设置
    Alpine.data("obpluginSettings", () => this.createState());
    Alpine.initTree(root);
  }

  hide(): void {
    Alpine.destroyTree(this.containerEl);
  }

  private createState(): SettingsState {
    const plugin = this.plugin;
    const currentVersion = plugin.manifest.version;

    return {
      badge: `v${currentVersion}`,
      autoCheck: plugin.settings.autoCheckUpdates,
      busy: false,
      statusText: "尚未检查更新",
      statusState: "idle",
      latest: "",
      exportFolder: plugin.settings.exportFolder,
      conflictMode: plugin.settings.conflictMode,
      conflictOpen: false,

      init(this: SettingsState): void {
        // x-model 改动后写回插件设置
        this.$watch?.("autoCheck", (value: boolean) => {
          plugin.settings.autoCheckUpdates = value;
          void plugin.saveSettings();
        });
      },

      async check(this: SettingsState): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        this.statusState = "checking";
        this.statusText = "正在检查…";
        this.latest = "";

        const result = await plugin.checkForUpdates(true);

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

      async update(this: SettingsState): Promise<void> {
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
            void reloadPlugin(plugin.app, plugin);
          }, 600);
        } catch (error) {
          this.busy = false;
          const message = error instanceof Error ? error.message : String(error);
          this.statusState = "error";
          this.statusText = `更新失败：${message}`;
          new Notice(`ObPlugin 更新失败：${message}`, 8000);
        }
      },

      async primaryAction(this: SettingsState): Promise<void> {
        await this.check();
        // 检查到新版本就直接更新，无需二次点击
        if (this.statusState === "update") {
          await this.update();
        }
      },

      async persistFolder(this: SettingsState): Promise<void> {
        const value = this.exportFolder.trim().replace(/^\/+|\/+$/g, "");
        this.exportFolder = value;
        plugin.settings.exportFolder = value;
        await plugin.saveSettings();
        new Notice(value ? `默认导出目录：${value}` : "已改为每次询问导出位置", 3000);
      },

      toggleConflictMenu(this: SettingsState): void {
        this.conflictOpen = !this.conflictOpen;
      },

      closeConflictMenu(this: SettingsState): void {
        this.conflictOpen = false;
      },

      async chooseConflict(this: SettingsState, mode: string): Promise<void> {
        this.conflictOpen = false;
        const next: ConflictMode = mode === "rename" ? "rename" : "overwrite";
        if (next === this.conflictMode) return;
        this.conflictMode = next;
        plugin.settings.conflictMode = next;
        await plugin.saveSettings();
        new Notice(next === "overwrite" ? "同名文件将直接覆盖" : "同名文件将自动加序号", 3000);
      },
    };
  }
}
