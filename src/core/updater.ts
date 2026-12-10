/**
 * 面板内自更新：下载指定 tag 的插件文件，写回插件目录，然后只重载本插件。
 * 下载源优先 Gitee raw（国内直连、无限额），失败时回落到 GitHub contents 接口。
 *
 * 更新具备原子性：先把全部文件下载到内存并校验，再一次性写入；
 * 写入中途失败会按备份回滚，避免留下「新 main.js + 旧 manifest.json」的错配。
 */
import { App, Plugin, requestUrl } from "obsidian";
import { GITEE_REPO, GITHUB_REPO, RELEASE_ASSETS, type ReleaseAsset } from "./config";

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

export interface UpdateProgress {
  file: string;
  index: number;
  total: number;
}

/** 插件自身所在目录（相对 Vault 根） */
function pluginDir(app: App, plugin: Plugin): string {
  return `${app.vault.configDir}/plugins/${plugin.manifest.id}`;
}

async function errorDetail(response: { status: number; json?: unknown }): Promise<string> {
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

interface DownloadResult {
  data?: ArrayBuffer;
  /** 所有可用源都返回 404，且没有网络错误 */
  missing: boolean;
  errors: string[];
}

/** 依次尝试 Gitee / GitHub；明确区分「文件不存在」与「下载失败」 */
async function downloadFile(tag: string, file: ReleaseAsset): Promise<DownloadResult> {
  const errors: string[] = [];
  let notFound = 0;

  for (const source of [downloadFromGitee, downloadFromGithub]) {
    try {
      const data = await source(tag, file);
      if (data === null) {
        notFound++;
        continue;
      }
      return { data, missing: false, errors };
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  return { missing: notFound > 0 && errors.length === 0, errors };
}

/** 校验下载内容：非空、manifest.json 可解析且版本/插件 id 正确 */
function validatePayload(
  file: ReleaseAsset,
  data: ArrayBuffer,
  expectedVersion: string,
  pluginId: string,
): void {
  if (data.byteLength === 0) throw new Error(`${file} 下载内容为空`);
  if (file !== "manifest.json") return;

  try {
    const manifest = JSON.parse(new TextDecoder().decode(data)) as {
      id?: string;
      version?: string;
    };
    if (manifest.version !== expectedVersion) {
      throw new Error(`版本号为 ${manifest.version ?? "未知"}，期望 ${expectedVersion}`);
    }
    if (manifest.id && manifest.id !== pluginId) {
      throw new Error(`插件 id 为 ${manifest.id}，与当前插件不符`);
    }
  } catch (error) {
    throw new Error(`manifest.json 无效：${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

interface Backup {
  path: string;
  existed: boolean;
  data: ArrayBuffer | null;
}

/**
 * 写入失败时把已动过的文件恢复到更新前状态。
 * 返回回滚失败的文件路径：非空说明插件可能处于「新旧混合」状态，必须让用户知道。
 */
async function rollback(app: App, backups: Backup[], touched: string[]): Promise<string[]> {
  const failed: string[] = [];
  for (const backup of backups) {
    if (!touched.includes(backup.path)) continue;
    try {
      if (backup.existed && backup.data) {
        await app.vault.adapter.writeBinary(backup.path, backup.data);
      } else {
        await app.vault.adapter.remove(backup.path);
      }
    } catch (error) {
      console.error("[obplugin] 更新回滚失败：", backup.path, error);
      failed.push(backup.path);
    }
  }
  return failed;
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
  const expectedVersion = version.replace(/^v/i, "");
  const dir = pluginDir(app, plugin);

  // ---- 阶段 1：全部下载到内存并校验，此阶段完全不碰磁盘 ----
  const payload = new Map<ReleaseAsset, ArrayBuffer>();
  for (let i = 0; i < RELEASE_ASSETS.length; i++) {
    const file = RELEASE_ASSETS[i];
    onProgress?.({ file, index: i + 1, total: RELEASE_ASSETS.length });

    const result = await downloadFile(tag, file);
    if (!result.data) {
      // 早期版本没有 styles.css，确认是「不存在」而非下载失败时才跳过
      if (file === "styles.css" && result.missing) continue;
      throw new Error(`${file} 下载失败（${result.errors.join("；") || "文件不存在"}）`);
    }
    validatePayload(file, result.data, expectedVersion, plugin.manifest.id);
    payload.set(file, result.data);
  }

  // ---- 阶段 2：备份现有文件 ----
  const backups: Backup[] = [];
  for (const file of payload.keys()) {
    const path = `${dir}/${file}`;
    if (await app.vault.adapter.exists(path)) {
      backups.push({ path, existed: true, data: await app.vault.adapter.readBinary(path) });
    } else {
      backups.push({ path, existed: false, data: null });
    }
  }

  // ---- 阶段 3：一次性写入；失败则回滚 ----
  const touched: string[] = [];
  try {
    for (const [file, data] of payload) {
      const path = `${dir}/${file}`;
      touched.push(path);
      await app.vault.adapter.writeBinary(path, data);
    }
  } catch (error) {
    const failed = await rollback(app, backups, touched);
    const message = error instanceof Error ? error.message : String(error);
    const rollbackNote =
      failed.length > 0
        ? `，以下文件回滚失败：${failed.join("、")}；插件可能处于新旧混合状态，请用 BRAT 重新安装`
        : "，已回滚到更新前状态";
    throw new Error(`写入更新文件失败（${message}）${rollbackNote}`, { cause: error });
  }
}
