/**
 * ACP 运行时目录：纯逻辑部分（目录定义、平台资源、下载地址、环境变量）。
 *
 * 安装策略：
 * - claude-code：官方独立二进制 release（zip/tar.gz，内置 claude-agent-acp + claude）
 * - deepseek-harness：便携 Node + npm 安装 @deepseek-ai/dsh（`--profile acp`）
 */
import type { LLMModuleSettings } from "../../../core/settings/config";
import { parseEnv } from "../llm/acp/launch";

export const ACP_AGENT_ID = "claude-code";
export const ACP_RUNTIME_VERSION = "0.114.0";
export const ACP_RUNTIME_TAG = `v${ACP_RUNTIME_VERSION}`;
const RELEASE_BASE = `https://github.com/agentclientprotocol/claude-agent-acp/releases/download/${ACP_RUNTIME_TAG}`;

/** DeepSeek 提供的 Anthropic 兼容入口 */
export const DEEPSEEK_ANTHROPIC_BASE = "https://api.deepseek.com/anthropic";

/** GitHub 资源在国内的加速镜像，按顺序尝试 */
export const GITHUB_MIRRORS = [
  "https://ghfast.top/",
  "https://gh-proxy.com/",
  "https://ghproxy.net/",
];

export type RuntimeArch = "x64" | "arm64";

export interface RuntimeDefinition {
  id: string;
  name: string;
  description: string;
  transport: "acp";
  installable: boolean;
  approxSize: string;
  version: string;
}

export const RUNTIMES: RuntimeDefinition[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    description: "官方 ACP 适配器，支持权限确认、diff 预览与审计日志。",
    transport: "acp",
    installable: true,
    approxSize: "约 239 MB",
    version: ACP_RUNTIME_VERSION,
  },
  {
    id: "deepseek-harness",
    name: "DeepSeek Harness",
    description: "DeepSeek 官方 agent 运行时，直接复用当前 DeepSeek Key。",
    transport: "acp",
    installable: true,
    approxSize: "约 150 MB",
    version: "0.2.0-rc.2",
  },
  {
    id: "codex-cli",
    name: "Codex CLI",
    description: "OpenAI Codex CLI，后续版本接入。",
    transport: "acp",
    installable: false,
    approxSize: "—",
    version: "",
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    description: "Google Gemini CLI，后续版本接入。",
    transport: "acp",
    installable: false,
    approxSize: "—",
    version: "",
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    description: "Qwen Code CLI，后续版本接入。",
    transport: "acp",
    installable: false,
    approxSize: "—",
    version: "",
  },
];

export function getRuntimeDefinition(id: string): RuntimeDefinition | null {
  return RUNTIMES.find((item) => item.id === id) ?? null;
}

export interface RuntimeAsset {
  os: "windows" | "darwin" | "linux";
  arch: RuntimeArch;
  /** release 附件文件名 */
  file: string;
  /** 解压格式 */
  format: "zip" | "tar.gz";
}

/** 把 Node 的 platform/arch 映射到官方 release 资源；不支持时返回 null */
export function resolveRuntimeAsset(
  platform: string,
  arch: string,
  musl = false,
): RuntimeAsset | null {
  if (arch !== "x64" && arch !== "arm64") return null;
  if (platform === "win32") {
    return { os: "windows", arch, file: `claude-agent-acp-windows-${arch}.zip`, format: "zip" };
  }
  if (platform === "darwin") {
    return { os: "darwin", arch, file: `claude-agent-acp-darwin-${arch}.zip`, format: "zip" };
  }
  if (platform === "linux") {
    return {
      os: "linux",
      arch,
      file: `claude-agent-acp-linux-${arch}${musl ? "-musl" : ""}.tar.gz`,
      format: "tar.gz",
    };
  }
  return null;
}

export function runtimeDownloadUrl(asset: RuntimeAsset): string {
  return `${RELEASE_BASE}/${asset.file}`;
}

/** 带国内镜像的下载地址列表（镜像优先，官方兜底） */
export function runtimeDownloadUrls(asset: RuntimeAsset): string[] {
  const official = runtimeDownloadUrl(asset);
  return [...GITHUB_MIRRORS.map((base) => `${base}${official}`), official];
}

/** 可执行文件名：Windows 带 .exe */
export function runtimeExecutableName(platform: string): string {
  return platform === "win32" ? "claude-agent-acp.exe" : "claude-agent-acp";
}

// ---------- DeepSeek Harness（便携 Node + npm 包） ----------

export const DSH_PACKAGE = "@deepseek-ai/dsh";
export const DSH_VERSION = "0.2.0-rc.2";
export const DSH_NODE_VERSION = "v22.20.0";

export const NPM_REGISTRIES = [
  "https://registry.npmmirror.com",
  "https://registry.npmjs.org",
];

export const NODE_MIRRORS = [
  "https://cdn.npmmirror.com/binaries/node",
  "https://mirrors.cloud.tencent.com/nodejs-release",
  "https://mirrors.huaweicloud.com/nodejs",
  "https://nodejs.org/dist",
];

export interface NodeAsset {
  /** 压缩包文件名 */
  file: string;
  /** 解压后的顶层目录名 */
  folder: string;
  format: "zip" | "tar.gz";
}

export function resolveNodeAsset(platform: string, arch: string): NodeAsset | null {
  if (arch !== "x64" && arch !== "arm64") return null;
  const v = DSH_NODE_VERSION;
  if (platform === "win32") {
    const folder = `node-${v}-win-${arch}`;
    return { file: `${folder}.zip`, folder, format: "zip" };
  }
  if (platform === "darwin") {
    const folder = `node-${v}-darwin-${arch}`;
    return { file: `${folder}.tar.gz`, folder, format: "tar.gz" };
  }
  if (platform === "linux") {
    const folder = `node-${v}-linux-${arch}`;
    return { file: `${folder}.tar.gz`, folder, format: "tar.gz" };
  }
  return null;
}

export function nodeDownloadUrls(asset: NodeAsset): string[] {
  return NODE_MIRRORS.map((base) => `${base}/${DSH_NODE_VERSION}/${asset.file}`);
}

export function nodeExecutableName(platform: string): string {
  return platform === "win32" ? "node.exe" : "node";
}

/** Node 压缩包内 npm 的 CLI 入口（相对 node 目录） */
export function npmCliPath(platform: string): string {
  return platform === "win32"
    ? "node_modules/npm/bin/npm-cli.js"
    : "lib/node_modules/npm/bin/npm-cli.js";
}

/** 构建 ACP 子进程环境变量；按运行时区分凭证注入 */
export function buildRuntimeEnv(
  llm: LLMModuleSettings,
  runtimeId: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  const preset = llm.preset;
  const active = preset === "anthropic" ? llm.anthropic : llm.openai;
  const key = (llm.keys[preset] || active.apiKey || "").trim();

  if (runtimeId === "deepseek-harness") {
    if (key) env.DEEPSEEK_API_KEY = key;
    env.DSH_TELEMETRY_MODE = "DISABLED";
    return { ...env, ...parseEnv(llm.acp.env) };
  }

  if (key) {
    if (preset === "deepseek") {
      const model = active.model || "deepseek-flash";
      env.ANTHROPIC_BASE_URL = DEEPSEEK_ANTHROPIC_BASE;
      env.ANTHROPIC_API_KEY = key;
      env.ANTHROPIC_AUTH_TOKEN = key;
      env.ANTHROPIC_MODEL = model;
      env.ANTHROPIC_SMALL_FAST_MODEL = model;
      env.OPENAI_API_KEY = key;
      env.OPENAI_BASE_URL = active.baseUrl;
    } else if (preset === "anthropic") {
      env.ANTHROPIC_BASE_URL = llm.anthropic.baseUrl;
      env.ANTHROPIC_API_KEY = key;
      env.ANTHROPIC_AUTH_TOKEN = key;
      env.ANTHROPIC_MODEL = llm.anthropic.model;
    } else if (preset === "openai") {
      env.OPENAI_API_KEY = key;
      env.OPENAI_BASE_URL = llm.openai.baseUrl;
      env.ANTHROPIC_API_KEY = key;
      env.ANTHROPIC_AUTH_TOKEN = key;
    } else if (llm.provider === "anthropic") {
      env.ANTHROPIC_BASE_URL = llm.anthropic.baseUrl;
      env.ANTHROPIC_API_KEY = key;
      env.ANTHROPIC_AUTH_TOKEN = key;
      env.ANTHROPIC_MODEL = llm.anthropic.model;
    } else {
      env.OPENAI_API_KEY = key;
      env.OPENAI_BASE_URL = llm.openai.baseUrl;
    }
  }

  return { ...env, ...parseEnv(llm.acp.env) };
}

/** 兼容旧调用：Claude 运行时环境变量 */
export function buildAcpEnv(llm: LLMModuleSettings): Record<string, string> {
  return buildRuntimeEnv(llm, "claude-code");
}
