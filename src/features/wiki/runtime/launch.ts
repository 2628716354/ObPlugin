/**
 * ACP 启动参数生成与连通性测试。
 * 启动细节（官方 dsh.cmd / 系统 PATH / 便携 Node）只留在这里，UI 不感知。
 */
import type { LLMModuleSettings } from "../../../core/settings/config";
import { AcpClient } from "../llm/acp/client";
import type { AcpLaunchConfig } from "../llm/acp/launch";
import type { AcpClientHost } from "../llm/acp/types";
import { buildRuntimeEnv } from "./agent";
import { getRuntimeStatus } from "./detect";
import { dshBinJs } from "./node";
import { nodeApi } from "../../../core/node-api";

/** 由运行时 + 当前模型配置生成启动参数；runtimeId 可覆盖全局选择 */
export function buildAgentLaunch(llm: LLMModuleSettings, runtimeId?: string): AcpLaunchConfig {
  const id = runtimeId || llm.runtimeId || "claude-code";
  const status = getRuntimeStatus(id);
  if (status.state === "unsupported") throw new Error(status.detail);
  if (status.state !== "installed" || !status.executable) {
    throw new Error("请先在设置面板安装所选 ACP 运行时");
  }

  if (id === "deepseek-harness") {
    const node = nodeApi();
    if (!node) throw new Error("仅桌面端支持");
    const env = buildRuntimeEnv(llm, id);

    // 插件自装：便携 Node + dsh 的 bin.js
    if (status.source === "managed") {
      return {
        command: status.executable,
        args: [dshBinJs(node), "--profile", "acp"],
        env,
        timeoutMs: llm.acp.timeoutMs,
      };
    }

    // 官方客户端内置的 dsh.cmd / 系统 PATH 的 dsh
    if (node.os.platform() === "win32") {
      return {
        command: node.process.env.ComSpec || "cmd.exe",
        args: ["/d", "/s", "/c", `"${status.executable}" --profile acp`],
        env,
        timeoutMs: llm.acp.timeoutMs,
        verbatimArgs: true,
      };
    }
    return {
      command: status.executable,
      args: ["--profile", "acp"],
      env,
      timeoutMs: llm.acp.timeoutMs,
    };
  }

  return {
    command: status.executable,
    args: [],
    env: buildRuntimeEnv(llm, id),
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

/** 启动一次 ACP 握手；DeepSeek Harness 会额外发一条最小真实请求 */
export async function testRuntime(llm: LLMModuleSettings): Promise<string> {
  const id = llm.runtimeId || "claude-code";
  const launch = buildAgentLaunch(llm);
  const node = nodeApi();
  const cwd = node?.os.homedir() ?? ".";

  let client: AcpClient | null = null;
  try {
    client = await AcpClient.start({
      launch: { ...launch, timeoutMs: 60_000 },
      cwd,
      host: TEST_HOST,
      onStderr: (text) => console.warn("[obplugin] ACP 测试:", text.trim()),
    });
    if (id === "deepseek-harness") {
      const sessionId = await client.newSession(cwd);
      for await (const update of client.prompt(sessionId, "请只回复：OK")) {
        if (
          update.sessionUpdate === "agent_message_chunk" &&
          (update as { content?: { text?: string } }).content?.text
        ) {
          break;
        }
      }
    }
    const status = getRuntimeStatus(id);
    return `ACP 连接成功（${status.detail}）`;
  } finally {
    client?.close();
  }
}
