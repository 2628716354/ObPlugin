/**
 * ACP 运行时目录：纯逻辑部分（平台资源名、下载地址、环境变量构建）。
 *
 * 目前只支持 Claude Code 的官方独立二进制（无需 Node）：
 * 每个 release 同时提供 `claude-agent-acp` 与 `claude` 两个可执行文件。
 */
import type { LLMModuleSettings } from "../../../core/settings/config";
import { parseEnv } from "../llm/acp/launch";

export const ACP_AGENT_ID = "claude-code";
export const ACP_RUNTIME_VERSION = "0.114.0";
export const ACP_RUNTIME_TAG = `v${ACP_RUNTIME_VERSION}`;
const RELEASE_BASE = `https://github.com/agentclientprotocol/claude-agent-acp/releases/download/${ACP_RUNTIME_TAG}`;

/** DeepSeek 提供的 Anthropic 兼容入口 */
export const DEEPSEEK_ANTHROPIC_BASE = "https://api.deepseek.com/anthropic";

export type RuntimeArch = "x64" | "arm64";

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

/** 可执行文件名：Windows 带 .exe */
export function runtimeExecutableName(platform: string): string {
  return platform === "win32" ? "claude-agent-acp.exe" : "claude-agent-acp";
}

/**
 * 构建 ACP 子进程环境变量。
 *
 * 目标：用户只需要在设置里粘贴一次密钥，ACP 自动复用。
 * - DeepSeek：走 Anthropic 兼容入口，同时设置 API Key 与 Auth Token；
 * - Anthropic：使用官方 Key；
 * - OpenAI / 自定义：同时写入 OPENAI_*，供后续 agent 使用；
 * - 最后合并 `acp.env`，保留手动覆盖能力。
 */
export function buildAcpEnv(llm: LLMModuleSettings): Record<string, string> {
  const env: Record<string, string> = {};
  const preset = llm.preset;
  const active = preset === "anthropic" ? llm.anthropic : llm.openai;
  const key = (llm.keys[preset] || active.apiKey || "").trim();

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
