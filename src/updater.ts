/**
 * 面板内自更新：从 GitHub 拉取指定 tag 的插件文件，写回插件目录，然后重载 Obsidian。
 * 走 api.github.com 的 contents 接口（raw 模式），避开可能被墙的 release-assets 域名。
 */
import { App, Plugin, requestUrl } from "obsidian";

const REPO = "2628716354/ObPlugin";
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

    const response = await requestUrl({
      url: `https://api.github.com/repos/${REPO}/contents/${file}?ref=${tag}`,
      headers: {
        Accept: "application/vnd.github.raw",
        "User-Agent": "obplugin-updater",
      },
      throw: false,
    });

    // 早期版本没有 styles.css，缺失时跳过
    if (response.status === 404 && file === "styles.css") continue;
    if (response.status !== 200) {
      throw new Error(`${file} 下载失败（HTTP ${response.status}）`);
    }
    if (response.arrayBuffer.byteLength === 0) {
      throw new Error(`${file} 下载内容为空`);
    }

    await app.vault.adapter.writeBinary(`${dir}/${file}`, response.arrayBuffer);
  }
}
