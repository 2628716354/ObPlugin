/**
 * AnyToMd 转换器运行时的安装 / 卸载（仅桌面端）。
 *
 * 转换器是一个 8MB 左右的单文件 N-API 模块，直接从 firecrawl/anydoc 的 GitHub Release
 * 下到插件目录 `bin/anydoc/` 下即可使用：不需要 npm、不需要子进程，也不写进 data.json。
 * 下载走 ACP 运行时同一套分块下载器（带进度、重定向、超时），这里只负责定位目录、
 * 查版本、落盘与清 require 缓存。
 */
import { requestUrl, type App, type PluginManifest } from "obsidian";
import { errorMessage } from "../../core/errors";
import { getNodeRequire } from "../../core/node";
import { migrateDirectoryOnce, runtimeRoot } from "../../core/runtime-root";
import { versionUpdateState } from "../../core/settings/update";
import { downloadFromMirrors, type DownloadProgress } from "../wiki/runtime/download";
import {
  ANYDOC_FALLBACK_VERSION,
  anydocAssetName,
  anydocMirrorUrls,
  anydocReleaseApi,
  anydocVersionFromTag,
} from "./platform";

/** 运行时状态：已安装 / 未安装 / 当前平台不支持 */
export type AnyDocState = "installed" | "missing" | "unsupported";

export interface AnyDocStatus {
  state: AnyDocState;
  /** 已安装的版本号（未安装或不支持时为空串） */
  version: string;
  /** 可直接显示的文案：未安装 / 已安装 v0.2.5 / 当前平台不支持 */
  detail: string;
}

export interface AnyDocInstallOptions {
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
}

/** 需要 `resolve` / `cache` 的 require（`getNodeRequire()` 的返回值类型里没有这两个成员） */
type NodeRequireWithCache = ((id: string) => any) & {
  resolve(id: string): string;
  cache: Record<string, unknown>;
};

/** 当前平台对应的资产名；不支持时返回 null */
function targetAsset(): string | null {
  return anydocAssetName(process.platform, process.arch);
}

/** Vault 在磁盘上的绝对路径（移动端 / 非文件系统适配器返回空串） */
function vaultBasePath(app: App): string {
  const adapter = app.vault.adapter as unknown as { getBasePath?: () => string };
  return typeof adapter.getBasePath === "function" ? adapter.getBasePath() : "";
}

/** 用 / 拼接并去掉多余的重复分隔符（Windows 下 Node 也认 /） */
function joinPath(...parts: string[]): string {
  return parts
    .map((part) => part.replace(/[\\/]+$/, ""))
    .filter((part) => part.length > 0)
    .join("/");
}

/**
 * 安装目录：统一放在运行时根目录的 `anydoc` 下（Windows 上是 `D:\.obplugin\anydoc`），
 * 旧版本的 `<插件目录>/bin/anydoc` 首次解析时整体搬过来。
 */
export function anydocInstallDir(app: App, manifest: PluginManifest): string | null {
  const legacy = legacyInstallDir(app, manifest);
  const root = runtimeRoot();
  if (!root) return legacy;

  const next = joinPath(root, "anydoc");
  if (legacy) migrateDirectoryOnce(legacy, next);
  return next;
}

/** 旧版本安装位置：插件目录下的 bin/anydoc */
function legacyInstallDir(app: App, manifest: PluginManifest): string | null {
  const base = vaultBasePath(app);
  const configDir = app.vault.configDir || ".obsidian";
  if (!base || !configDir) return null;
  return joinPath(base, configDir, "plugins", manifest.id, "bin", "anydoc");
}

/**
 * 安装文件名带上版本：Windows 会锁住已加载的 .node，覆盖同名文件必然失败，
 * 所以升级就换一个新文件名（`anydoc.win32-x64-msvc-v0.2.5.node`）。
 */
function nodeFileName(asset: string, version: string): string {
  return asset.replace(/\.node$/i, `-v${version}.node`);
}

function exists(require: (id: string) => any, path: string): boolean {
  try {
    return Boolean((require("fs") as { existsSync(path: string): boolean }).existsSync(path));
  } catch {
    return false;
  }
}

/** 目录里现存的 .node（升级残留也能用来兜底） */
function firstNodeFile(dir: string, require: (id: string) => any): string | null {
  try {
    const fs = require("fs") as { readdirSync(path: string): string[] };
    const name = fs.readdirSync(dir).find((entry) => entry.toLowerCase().endsWith(".node"));
    return name ? joinPath(dir, name) : null;
  } catch {
    return null;
  }
}

/** 已安装的 .node 绝对路径；未安装时返回「将要安装的位置」，不支持平台返回 null */
export function anydocNodePath(app: App, manifest: PluginManifest): string | null {
  const asset = targetAsset();
  const dir = anydocInstallDir(app, manifest);
  const require = getNodeRequire();
  if (!asset || !dir || !require) return null;

  const marker = readMarker(dir, require);
  if (marker) {
    if (!marker.file) return joinPath(dir, nodeFileName(asset, marker.version));
    const candidate = joinPath(dir, marker.file);
    if (exists(require, candidate)) return candidate;
  }
  // 版本标记丢了（或被手工删过）但文件还在：直接用现存的 .node
  const found = firstNodeFile(dir, require);
  if (found) return found;
  return joinPath(dir, nodeFileName(asset, marker?.version || ANYDOC_FALLBACK_VERSION));
}

function unsupportedStatus(): AnyDocStatus {
  return {
    state: "unsupported",
    version: "",
    detail: "当前平台不支持（仅桌面端 Windows x64 / macOS / Linux）",
  };
}

/** 当前转换器状态；不抛错，移动端直接是「不支持」 */
export function anydocStatus(app: App, manifest: PluginManifest): AnyDocStatus {
  const asset = targetAsset();
  const dir = anydocInstallDir(app, manifest);
  if (!asset || !dir || !getNodeRequire()) return unsupportedStatus();

  try {
    const require = getNodeRequire();
    if (!require) return unsupportedStatus();

    // 「已安装」以 version.txt 为准：卸载时删不掉被占用的 .node，只能删这个标记
    const marker = readMarker(dir, require);
    if (!marker) return { state: "missing", version: "", detail: "未安装" };

    const expected = marker.file ? joinPath(dir, marker.file) : "";
    if (!(expected && exists(require, expected)) && !firstNodeFile(dir, require)) {
      return { state: "missing", version: "", detail: "未安装" };
    }

    return { state: "installed", version: marker.version, detail: `已安装 v${marker.version}` };
  } catch {
    return { state: "missing", version: "", detail: "未安装" };
  }
}

/**
 * 版本标记 `version.txt`：第一行版本号，第二行实际文件名。
 * 重装会换一个新文件名（旧文件被 Windows 锁着删不掉），所以要记下来才知道该加载哪个。
 */
interface InstallMarker {
  version: string;
  file: string;
}

/** 读版本标记；读不到返回 null（同时作为「是否已安装」的标记） */
function readMarker(dir: string, require: (id: string) => any): InstallMarker | null {
  try {
    const fs = require("fs") as { readFileSync(path: string, encoding: string): string };
    const lines = fs
      .readFileSync(joinPath(dir, "version.txt"), "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim());
    const version = lines[0] ?? "";
    if (!version) return null;
    return { version, file: lines[1] ?? "" };
  } catch {
    return null;
  }
}

/** 最新版本号：接口不可达时用兜底常量，不因为查不到版本就装不了 */
export async function latestAnyDocVersion(): Promise<string> {
  try {
    const response = await requestUrl({
      url: anydocReleaseApi(),
      headers: { Accept: "application/vnd.github+json" },
    });
    const tag = (response.json as { tag_name?: unknown } | null | undefined)?.tag_name;
    return anydocVersionFromTag(tag) || ANYDOC_FALLBACK_VERSION;
  } catch {
    return ANYDOC_FALLBACK_VERSION;
  }
}

/** 检查更新的结果：已装版本 / 最新版本 / 是否该升级 */
export interface AnyDocUpdateInfo {
  current: string;
  latest: string;
  hasUpdate: boolean;
}

/**
 * 检查转换器是否有新版本：已装版本取 `version.txt` 第一行，最新版本查 GitHub Release。
 * 查询失败不会抛错（回退到兜底版本），所以结论最多是「已是最新」，不会误报要升级。
 */
export async function checkAnyDocUpdate(
  app: App,
  manifest: PluginManifest,
): Promise<AnyDocUpdateInfo> {
  const current = anydocStatus(app, manifest).version;
  const latest = await latestAnyDocVersion();
  return { current, latest, hasUpdate: versionUpdateState(current, latest) === "update" };
}

/**
 * 测试转换：用一小段 CSV 走一遍已装的转换器，确认这个 .node 真的能用。
 * 返回可直接展示的文案；失败时抛出带原始 message 的错误（由调用方提示）。
 */
export async function testAnyDoc(app: App, manifest: PluginManifest): Promise<string> {
  const require = getNodeRequire() as NodeRequireWithCache | null;
  if (!require) throw new Error("仅桌面端支持测试转换");

  const nodePath = anydocNodePath(app, manifest);
  if (!nodePath || !exists(require, nodePath)) throw new Error("转换器尚未安装，请先下载");

  const status = anydocStatus(app, manifest);
  try {
    const api = require(nodePath) as {
      toMarkdownBytes?: (bytes: Uint8Array, format: string) => unknown;
    };
    if (typeof api.toMarkdownBytes !== "function") {
      throw new Error("转换器缺少 toMarkdownBytes 接口");
    }

    const result = await api.toMarkdownBytes(new TextEncoder().encode("a,b\n1,2"), "csv");
    const text =
      typeof result === "string"
        ? result
        : new TextDecoder().decode(result as Uint8Array);
    if (!text.includes("a") || !text.includes("1")) {
      throw new Error(`转换结果不符合预期：${text.slice(0, 80)}`);
    }
  } catch (error) {
    throw new Error(`转换失败：${errorMessage(error)}`);
  }

  return `转换正常（${status.version || "版本未知"}）`;
}

/**
 * 下载并安装转换器。
 * 先下到同目录的临时文件，成功后再替换正式文件，避免中途失败留下半截 .node。
 */
export async function installAnyDoc(
  app: App,
  manifest: PluginManifest,
  options: AnyDocInstallOptions = {},
): Promise<AnyDocStatus> {
  const asset = targetAsset();
  if (!asset) throw new Error(unsupportedStatus().detail);

  const require = getNodeRequire() as NodeRequireWithCache | null;
  if (!require) throw new Error("仅桌面端支持下载转换器");

  const dir = anydocInstallDir(app, manifest);
  if (!dir) throw new Error("无法定位插件目录，未能安装转换器");

  const fs = require("fs") as {
    readdirSync(path: string): string[];
    promises: {
      mkdir(path: string, options: { recursive: boolean }): Promise<unknown>;
      rename(from: string, to: string): Promise<void>;
      rm(path: string, options: { force?: boolean; recursive?: boolean }): Promise<void>;
      writeFile(path: string, data: string, encoding: string): Promise<void>;
    };
  };
  await fs.promises.mkdir(dir, { recursive: true });

  const version = await latestAnyDocVersion();
  // 文件名带时间戳：重装时不能覆盖正在被 Obsidian 加载的旧 .node（Windows 会 EBUSY），
  // 只能换一个新名字，再让 version.txt 指向它
  const fileName = `${asset.replace(/\.node$/i, "")}-v${version}-${Date.now()}.node`;
  const target = joinPath(dir, fileName);
  const temp = `${target}.download`;
  await downloadFromMirrors(anydocMirrorUrls(version, asset), temp, {
    onProgress: options.onProgress,
    signal: options.signal,
  });
  await fs.promises.rename(temp, target);
  await fs.promises.writeFile(joinPath(dir, "version.txt"), `${version}\n${fileName}`, "utf8");

  // 旧版本残留：Windows 上正被占用的删不掉，留着下次安装或重启后再清
  try {
    for (const entry of fs.readdirSync(dir)) {
      if (entry === fileName || !entry.toLowerCase().endsWith(".node")) continue;
      await fs.promises.rm(joinPath(dir, entry), { force: true }).catch(() => undefined);
    }
  } catch {
    /* 目录读不到不影响本次安装 */
  }

  // 重装后必须丢掉旧模块，否则下次转换还在用上一次加载进内存的那份
  clearRequireCache(require, target);
  return anydocStatus(app, manifest);
}

/** 移除整个安装目录（含 .node 与 version.txt） */
export async function uninstallAnyDoc(app: App, manifest: PluginManifest): Promise<void> {
  const require = getNodeRequire() as NodeRequireWithCache | null;
  if (!require) return;

  const dir = anydocInstallDir(app, manifest);
  if (!dir) return;

  const nodePath = anydocNodePath(app, manifest);
  if (nodePath) clearRequireCache(require, nodePath);

  const fs = require("fs") as {
    promises: { rm(path: string, options: { recursive?: boolean; force?: boolean }): Promise<void> };
  };
  try {
    await fs.promises.rm(dir, { recursive: true, force: true });
  } catch {
    // Windows 上已加载的 .node 删不掉：先删版本标记，让状态回到「未安装」，
    // 残留文件由下一次安装或重启后清理
    await fs.promises.rm(joinPath(dir, "version.txt"), { force: true }).catch(() => undefined);
  }
}

/** 在系统文件管理器里打开安装目录；还没下载时给出明确提示 */
export function openAnyDocDirectory(app: App, manifest: PluginManifest): Promise<void> {
  const require = getNodeRequire();
  if (!require) return Promise.reject(new Error("仅桌面端支持"));

  const dir = anydocInstallDir(app, manifest);
  if (!dir) return Promise.reject(new Error("无法获取安装目录"));

  const fs = require("fs") as { existsSync(path: string): boolean };
  if (!fs.existsSync(dir)) return Promise.reject(new Error("安装目录不存在，请先下载转换器"));

  const platform = (require("os") as { platform(): string }).platform();
  const command = platform === "win32" ? "explorer.exe" : platform === "darwin" ? "open" : "xdg-open";
  // explorer.exe 对混用 / 的路径会当成无效路径，直接落到「文档」；统一换成反斜杠
  const target = platform === "win32" ? dir.replace(/\//g, "\\") : dir;

  return new Promise((resolve, reject) => {
    const child = (
      require("child_process") as {
        spawn(
          cmd: string,
          args: string[],
          options: { cwd: string },
        ): { on(event: string, cb: (...args: unknown[]) => void): void };
      }
    ).spawn(command, [target], { cwd: target });
    child.on("error", (...args) => reject(args[0] as Error));
    // 文件管理器是常驻进程，spawn 成功即视为已打开
    child.on("spawn", () => resolve());
  });
}

/** 清掉 Node 对该文件的 require 缓存（文件不存在时 resolve 会抛错，忽略即可） */
function clearRequireCache(require: NodeRequireWithCache, file: string): void {
  try {
    delete require.cache[require.resolve(file)];
  } catch {
    /* 尚未安装或 resolve 失败：没有缓存可清 */
  }
}
