/**
 * ACP 运行时安装与卸载：Claude 独立二进制 / DeepSeek Harness（便携 Node + npm）。
 * 下载进度、镜像回退与解压校验都在这里收口。
 */
import {
  DSH_PACKAGE,
  DSH_VERSION,
  NPM_REGISTRIES,
  nodeDownloadUrls,
  nodeExecutableName,
  npmCliPath,
  resolveNodeAsset,
  resolveRuntimeAsset,
  runtimeDownloadUrls,
} from "./agent";
import { getRuntimeStatus, type RuntimeStatus } from "./detect";
import { downloadFromMirrors, type DownloadProgress } from "./download";
import {
  claudeDir,
  dshNodeDir,
  dshRoot,
  extractArchive,
  isMusl,
  removeQuietly,
} from "./node";
import { nodeApi, type NodeApi } from "../../../core/node-api";
import { toError } from "../../../core/errors";

export interface InstallCallbacks {
  /** 阶段文案或 npm 输出 */
  onText?: (text: string) => void;
  /** 下载进度（字节） */
  onDownload?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
}

export async function installRuntime(
  id: string,
  callbacks: InstallCallbacks = {},
): Promise<RuntimeStatus> {
  const node = nodeApi();
  if (!node) throw new Error("仅桌面端支持：当前环境无法安装运行时");

  if (id === "deepseek-harness") {
    await installDeepSeekHarness(node, callbacks);
  } else {
    await installClaude(node, callbacks);
  }

  const status = getRuntimeStatus(id);
  if (status.state !== "installed") {
    throw new Error("安装完成，但没有找到可执行文件");
  }
  callbacks.onText?.(status.detail);
  return status;
}

async function installClaude(node: NodeApi, callbacks: InstallCallbacks): Promise<void> {
  const platform = node.os.platform();
  const asset = resolveRuntimeAsset(platform, node.os.arch(), isMusl(node.fs));
  if (!asset) throw new Error(`暂不支持当前平台：${platform}/${node.os.arch()}`);

  const dir = claudeDir(node);
  node.fs.mkdirSync(dir, { recursive: true });
  const archivePath = node.path.join(dir, asset.file);

  try {
    callbacks.onText?.("正在下载 Claude Code 运行时…");
    await downloadFromMirrors(runtimeDownloadUrls(asset), archivePath, {
      onProgress: callbacks.onDownload,
      signal: callbacks.signal,
    });
    callbacks.onText?.("正在解压运行时…");
    extractArchive(node, archivePath, dir, asset.format);
  } finally {
    removeQuietly(node, archivePath);
  }
}

async function installDeepSeekHarness(node: NodeApi, callbacks: InstallCallbacks): Promise<void> {
  const platform = node.os.platform();
  const asset = resolveNodeAsset(platform, node.os.arch());
  if (!asset) throw new Error(`暂不支持当前平台：${platform}/${node.os.arch()}`);

  const root = dshRoot(node);
  node.fs.mkdirSync(root, { recursive: true });
  const archivePath = node.path.join(root, asset.file);

  try {
    callbacks.onText?.(`正在下载 Node ${asset.file}…`);
    await downloadFromMirrors(nodeDownloadUrls(asset), archivePath, {
      onProgress: callbacks.onDownload,
      signal: callbacks.signal,
    });

    callbacks.onText?.("正在解压 Node 运行时…");
    extractArchive(node, archivePath, root, asset.format);

    const extracted = node.path.join(root, asset.folder);
    if (!node.fs.existsSync(extracted)) {
      throw new Error(`解压后未找到 Node 目录：${asset.folder}`);
    }
    const target = dshNodeDir(node);
    node.fs.rmSync(target, { recursive: true, force: true });
    node.fs.renameSync(extracted, target);
  } finally {
    removeQuietly(node, archivePath);
  }

  callbacks.onText?.("正在安装 DeepSeek Harness（npm 依赖较多，请稍候）…");
  await installDshPackage(node, callbacks);
}

async function installDshPackage(node: NodeApi, callbacks: InstallCallbacks): Promise<void> {
  const platform = node.os.platform();
  const nodeExe = node.path.join(dshNodeDir(node), nodeExecutableName(platform));
  const npmCli = node.path.join(dshNodeDir(node), npmCliPath(platform));
  const appDir = node.path.join(dshRoot(node), "dsh");

  if (!node.fs.existsSync(nodeExe)) throw new Error("便携 Node 安装失败：缺少 node 可执行文件");
  if (!node.fs.existsSync(npmCli)) throw new Error("便携 Node 安装失败：缺少 npm");

  let lastError: Error | null = null;
  for (const registry of NPM_REGISTRIES) {
    try {
      await runNpmInstall(node, nodeExe, npmCli, appDir, registry, callbacks);
      return;
    } catch (error) {
      lastError = toError(error);
      callbacks.onText?.(`镜像 ${registry} 失败，尝试下一个源…`);
    }
  }
  throw lastError ?? new Error("npm 安装失败");
}

function runNpmInstall(
  node: NodeApi,
  nodeExe: string,
  npmCli: string,
  appDir: string,
  registry: string,
  callbacks: InstallCallbacks,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (callbacks.signal?.aborted) {
      reject(new Error("已取消安装"));
      return;
    }

    const child = node.childProcess.spawn(
      nodeExe,
      [
        npmCli,
        "install",
        `${DSH_PACKAGE}@${DSH_VERSION}`,
        "--prefix",
        appDir,
        "--registry",
        registry,
        "--no-audit",
        "--no-fund",
        "--loglevel",
        "error",
      ],
      { cwd: dshRoot(node), env: node.process.env },
    );

    const onText = (chunk: unknown): void => {
      const text = String(chunk).trim();
      if (text) callbacks.onText?.(text.slice(0, 300));
    };
    child.stdout.on("data", onText);
    child.stderr.on("data", onText);

    const onAbort = (): void => {
      try {
        child.kill();
      } catch {
        /* 进程可能已退出 */
      }
      reject(new Error("已取消安装"));
    };
    callbacks.signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (...args) => {
      callbacks.signal?.removeEventListener("abort", onAbort);
      reject(args[0] as Error);
    });
    child.on("exit", (...args) => {
      callbacks.signal?.removeEventListener("abort", onAbort);
      const code = Number(args[0]);
      if (code === 0) resolve();
      else reject(new Error(`npm 安装失败（退出码 ${code}）`));
    });
  });
}

export function uninstallRuntime(id: string): void {
  const node = nodeApi();
  if (!node) throw new Error("仅桌面端支持");
  const dir = id === "deepseek-harness" ? dshRoot(node) : claudeDir(node);
  node.fs.rmSync(dir, { recursive: true, force: true });
}

/** 已安装运行时的目录；未安装时返回预期的安装位置 */
export function getRuntimeDirectory(id: string): string | null {
  const node = nodeApi();
  if (!node) return null;

  const status = getRuntimeStatus(id);
  if (status.state === "installed" && status.directory) return status.directory;
  return id === "deepseek-harness" ? dshRoot(node) : claudeDir(node);
}

/** 在系统文件管理器中打开安装目录 */
export function openRuntimeDirectory(id: string): Promise<void> {
  const node = nodeApi();
  if (!node) return Promise.reject(new Error("仅桌面端支持"));

  const dir = getRuntimeDirectory(id);
  if (!dir) return Promise.reject(new Error("无法获取安装目录"));
  if (!node.fs.existsSync(dir)) return Promise.reject(new Error("安装目录不存在"));

  const platform = node.os.platform();
  const command = platform === "win32" ? "explorer.exe" : platform === "darwin" ? "open" : "xdg-open";

  return new Promise((resolve, reject) => {
    const child = node.childProcess.spawn(command, [dir], { cwd: dir, env: node.process.env });
    child.on("error", (...args) => reject(args[0] as Error));
    // 文件管理器是常驻进程，spawn 成功即可认为已打开
    setTimeout(resolve, 300);
  });
}
