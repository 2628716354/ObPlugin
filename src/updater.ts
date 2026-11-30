/**
 * 面板内自更新：下载指定 tag 的插件文件，写回插件目录，然后重载 Obsidian。
 * 下载源优先 Gitee raw（国内直连、无限额），失败时回落到 GitHub contents 接口。
 */
import { App, Plugin, requestUrl } from "obsidian";

/** Obsidian 未公开的插件管理器接口，仅用到这三个成员 */
interface PluginManagerLike {
  disablePlugin(id: string): Promise<void>;
  loadManifests(): Promise<void>;
  enablePlugin(id: string): Promise<boolean>;
}

/**
 * 只重载插件自身，不影响 Obsidian 其他部分。
 * 顺序与 Obsidian 内置的 plugin:reload 一致：禁用 → 重新读取 manifests → 启用。
 * 失败时回退为整体重载。
 */
export async function reloadPlugin(app: App, plugin: Plugin): Promise<void> {
  const id = plugin.manifest.id;
  const manager = (app as unknown as { plugins?: PluginManagerLike }).plugins;

  try {
    if (!manager) throw new Error("无法访问插件管理器");

    await manager.disablePlugin(id);
    // 重新读盘上的 manifest.json，让版本号、名称同步为新的
    await manager.loadManifests();
    const enabled = await manager.enablePlugin(id);
    if (!enabled) throw new Error("插件启用失败");
    // 禁用插件会让设置页失去内容，重载后把页签重新定位回本插件，避免出现空白面板
    reopenSettingsTab(app, id);
  } catch (error) {
    console.warn("[obplugin] 插件热重载失败，回退为整体重载", error);
    (
      app as unknown as { commands?: { executeCommandById(id: string): boolean } }
    ).commands?.executeCommandById("app:reload");
  }
}

/** Obsidian 设置窗口（未公开接口），只用到定位页签的方法 */
interface SettingModalLike {
  openTabById?(tabId: string): void;
}

/** 设置窗口开着时，重载后重新定位到本插件页签，避免面板空白 */
function reopenSettingsTab(app: App, id: string): void {
  try {
    const setting = (app as unknown as { setting?: SettingModalLike }).setting;
    setting?.openTabById?.(id);
  } catch (error) {
    console.warn("[obplugin] 重新定位设置页签失败", error);
  }
}

const GITEE_REPO = "goodzs/ObPlugin";const GITHUB_REPO = "2628716354/ObPlugin";
const FILES = ["main.js", "manifest.json", "styles.css"] as const;

export interface UpdateProgress {
  file: string;
  index: number;
  total: number;
}

/** 插件自身所在目录（相对 Vault 根） */
function pluginDir(app: App, plugin: Plugin): string {
  return `${app.vault.configDir}/plugins/${plugin.manifest.id}`;
}

async function errorDetail(response: {
  status: number;
  json?: unknown;
}): Promise<string> {
  try {
    const message = (response.json as { message?: string } | undefined)?.message;
    return message ? `：${message}` : "";
  } catch {
    return "";
  }
}

/** 从 Gitee raw 取文件；404 返回 null */
async function downloadFromGitee(tag: string, file: string): Promise<ArrayBuffer | null> {
  const response = await requestUrl({
    url: `https://gitee.com/${GITEE_REPO}/raw/${tag}/${file}`,
    throw: false,
  });
  if (response.status === 404) return null;
  if (response.status !== 200) throw new Error(`Gitee 返回 ${response.status}`);
  return response.arrayBuffer;
}

/** 从 GitHub contents 接口取文件（raw 模式）；404 返回 null */
async function downloadFromGithub(tag: string, file: string): Promise<ArrayBuffer | null> {
  const response = await requestUrl({
    url: `https://api.github.com/repos/${GITHUB_REPO}/contents/${file}?ref=${tag}`,
    headers: {
      Accept: "application/vnd.github.raw",
      "User-Agent": "obplugin-updater",
    },
    throw: false,
  });
  if (response.status === 404) return null;
  if (response.status !== 200) {
    throw new Error(`GitHub 返回 ${response.status}${await errorDetail(response)}`);
  }
  return response.arrayBuffer;
}

/**
 * 下载并覆盖插件文件。
 * @param version 目标版本号，形如 1.3.0 或 v1.3.0
 */
export async function installRelease(
  app: App,
  plugin: Plugin,
  version: string,
  onProgress?: (progress: UpdateProgress) => void,
): Promise<void> {
  const tag = version.startsWith("v") ? version : `v${version}`;
  const dir = pluginDir(app, plugin);

  for (let i = 0; i < FILES.length; i++) {
    const file = FILES[i];
    onProgress?.({ file, index: i + 1, total: FILES.length });

    const errors: string[] = [];
    let data: ArrayBuffer | null = null;

    try {
      data = await downloadFromGitee(tag, file);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }

    if (!data) {
      try {
        data = await downloadFromGithub(tag, file);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }

    // 早期版本没有 styles.css，缺失时跳过
    if (!data) {
      if (file === "styles.css") continue;
      throw new Error(`${file} 下载失败（${errors.join("；") || "文件不存在"}）`);
    }
    if (data.byteLength === 0) {
      throw new Error(`${file} 下载内容为空`);
    }

    await app.vault.adapter.writeBinary(`${dir}/${file}`, data);
  }
}
