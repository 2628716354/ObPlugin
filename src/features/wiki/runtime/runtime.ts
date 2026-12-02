/**
 * ACP 运行时管理（桌面端）：下载官方独立二进制、解压、检测与启动。
 *
 * 运行时放在 `~/.obplugin/runtime/<agent>/<version>`，不写进 Vault，
 * 避免 node_modules / 二进制被同步盘同步。所有 Node 能力都经 getNodeRequire 守卫。
 */
import { requestUrl } from "obsidian";
import { unzipSync } from "fflate";
import type { LLMModuleSettings } from "../../../core/settings/config";
import { AcpClient } from "../llm/acp/client";
import type { AcpLaunchConfig } from "../llm/acp/launch";
import { getNodeRequire } from "../llm/acp/transport";
import type { AcpClientHost } from "../llm/acp/types";
import {
  ACP_AGENT_ID,
  ACP_RUNTIME_VERSION,
  buildAcpEnv,
  resolveRuntimeAsset,
  runtimeDownloadUrl,
  runtimeExecutableName,
  type RuntimeAsset,
} from "./agent";

export type RuntimeState = "unsupported" | "not-installed" | "installed";

export interface RuntimeStatus {
  state: RuntimeState;
  version?: string;
  executable?: string;
  detail: string;
}

interface NodeApi {
  fs: {
    existsSync(path: string): boolean;
    mkdirSync(path: string, options: { recursive: boolean }): void;
    readFileSync(path: string): Uint8Array;
    writeFileSync(path: string, data: Uint8Array): void;
    readdirSync(path: string, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
    unlinkSync(path: string): void;
    chmodSync?(path: string, mode: number): void;
  };
  os: {
    platform(): string;
    arch(): string;
    homedir(): string;
  };
  path: {
    join(...parts: string[]): string;
    dirname(path: string): string;
  };
  childProcess: {
    execFileSync(file: string, args: string[]): void;
  };
}

function nodeApi(): NodeApi | null {
  const require = getNodeRequire();
  if (!require) return null;
  try {
    return {
      fs: require("fs"),
      os: require("os"),
      path: require("path"),
      childProcess: require("child_process"),
    };
  } catch {
    return null;
  }
}

function isMusl(fs: NodeApi["fs"]): boolean {
  try {
    return fs.existsSync("/etc/alpine-release");
  } catch {
    return false;
  }
}

/** 运行时根目录：~/.obplugin/runtime/claude-code/0.114.0 */
export function runtimeRoot(): string | null {
  const node = nodeApi();
  if (!node) return null;
  return node.path.join(
    node.os.homedir(),
    ".obplugin",
    "runtime",
    ACP_AGENT_ID,
    ACP_RUNTIME_VERSION,
  );
}

/** 在根目录及一级子目录中查找可执行文件（兼容压缩包内带一层目录） */
function findExecutable(
  fs: NodeApi["fs"],
  path: NodeApi["path"],
  root: string,
  name: string,
): string | null {
  try {
    const direct = path.join(root, name);
    if (fs.existsSync(direct)) return direct;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const nested = path.join(root, entry.name, name);
      if (fs.existsSync(nested)) return nested;
    }
  } catch {
    /* 目录不存在 */
  }
  return null;
}

export function getRuntimeStatus(): RuntimeStatus {
  const node = nodeApi();
  if (!node) return { state: "unsupported", detail: "ACP 仅桌面端支持" };

  const platform = node.os.platform();
  const arch = node.os.arch();
  const asset = resolveRuntimeAsset(platform, arch, isMusl(node.fs));
  if (!asset) {
    return { state: "unsupported", detail: `暂不支持当前平台：${platform}/${arch}` };
  }

  const root = runtimeRoot();
  if (!root) return { state: "unsupported", detail: "无法获取用户目录" };

  const executable = findExecutable(node.fs, node.path, root, runtimeExecutableName(platform));
  if (executable) {
    return {
      state: "installed",
      version: ACP_RUNTIME_VERSION,
      executable,
      detail: `已安装 v${ACP_RUNTIME_VERSION}`,
    };
  }
  return { state: "not-installed", detail: "尚未安装（约 239 MB）" };
}

/** 下载并安装运行时；progress 用于更新设置面板状态文案 */
export async function installRuntime(
  progress?: (text: string) => void,
): Promise<RuntimeStatus> {
  const node = nodeApi();
  if (!node) throw new Error("ACP 仅桌面端支持：当前环境无法安装运行时");

  const platform = node.os.platform();
  const asset = resolveRuntimeAsset(platform, node.os.arch(), isMusl(node.fs));
  if (!asset) throw new Error(`暂不支持当前平台：${platform}/${node.os.arch()}`);

  const root = runtimeRoot();
  if (!root) throw new Error("无法获取用户目录");

  node.fs.mkdirSync(root, { recursive: true });
  const archivePath = node.path.join(root, asset.file);

  try {
    progress?.("正在下载运行时（约 239 MB）…");
    const response = await requestUrl({ url: runtimeDownloadUrl(asset), throw: false });
    if (response.status !== 200) {
      throw new Error(`下载失败（HTTP ${response.status}）：${runtimeDownloadUrl(asset)}`);
    }
    node.fs.writeFileSync(archivePath, new Uint8Array(response.arrayBuffer));

    progress?.("正在解压运行时…");
    extractArchive(node, asset, archivePath, root);
  } finally {
    try {
      if (node.fs.existsSync(archivePath)) node.fs.unlinkSync(archivePath);
    } catch {
      /* 清理失败不影响使用 */
    }
  }

  const status = getRuntimeStatus();
  if (status.state !== "installed") {
    throw new Error("解压完成，但没有找到 claude-agent-acp 可执行文件");
  }
  progress?.(status.detail);
  return status;
}

function extractArchive(
  node: NodeApi,
  asset: RuntimeAsset,
  archivePath: string,
  root: string,
): void {
  if (asset.format === "zip") {
    const entries = unzipSync(node.fs.readFileSync(archivePath));
    for (const [name, data] of Object.entries(entries)) {
      // 跳过 macOS 的元数据目录
      if (name.startsWith("__MACOSX/")) continue;
      const target = node.path.join(root, name);
      node.fs.mkdirSync(node.path.dirname(target), { recursive: true });
      node.fs.writeFileSync(target, data);
      if (!name.endsWith(".exe")) node.fs.chmodSync?.(target, 0o755);
    }
    return;
  }

  // Linux 的 tar.gz 交给系统 tar（macOS / Linux 均自带）
  node.childProcess.execFileSync("tar", ["-xzf", archivePath, "-C", root]);
}

/** 由运行时 + 当前模型配置生成启动参数 */
export function buildAgentLaunch(llm: LLMModuleSettings): AcpLaunchConfig {
  const status = getRuntimeStatus();
  if (status.state === "unsupported") throw new Error(status.detail);
  if (status.state !== "installed" || !status.executable) {
    throw new Error("请先在设置面板安装 ACP 运行时");
  }
  return {
    command: status.executable,
    args: [],
    env: buildAcpEnv(llm),
    timeoutMs: llm.acp.timeoutMs,
  };
}

const TEST_HOST: AcpClientHost = {
  readFile: async (request) => {
    throw new Error(`测试模式不读取文件：${request.path}`);
  },
  writeFile: async (request) => {
    throw new Error(`测试模式不写入文件：${request.path}`);
  },
  requestPermission: async () => ({ outcome: "cancelled" }),
};

/** 启动一次 ACP 握手，验证运行时与凭证是否可用 */
export async function testRuntime(llm: LLMModuleSettings): Promise<string> {
  const launch = buildAgentLaunch(llm);
  const client = await AcpClient.start({
    launch: { ...launch, timeoutMs: 30_000 },
    cwd: runtimeRoot() ?? ".",
    host: TEST_HOST,
    onStderr: (text) => console.warn("[obplugin] ACP 测试:", text.trim()),
  });
  try {
    return `ACP 连接成功（v${ACP_RUNTIME_VERSION}）`;
  } finally {
    client.close();
  }
}
