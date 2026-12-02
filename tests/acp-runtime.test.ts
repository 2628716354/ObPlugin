import { describe, expect, it } from "vitest";
import {
  ACP_RUNTIME_TAG,
  buildAcpEnv,
  buildRuntimeEnv,
  nodeDownloadUrls,
  resolveNodeAsset,
  resolveRuntimeAsset,
  runtimeDownloadUrl,
  runtimeExecutableName,
} from "../src/features/wiki/runtime/agent";
import { normalizeSettings } from "../src/core/settings/config";

function llmWith(preset: string, keys: Record<string, string>, extra: Record<string, unknown> = {}) {
  return normalizeSettings({
    llm: {
      preset,
      keys: { deepseek: "", openai: "", anthropic: "", custom: "", ...keys },
      ...extra,
    },
  }).llm;
}

describe("ACP 运行时资源映射", () => {
  it("Windows / macOS 使用 zip，Linux 使用 tar.gz", () => {
    expect(resolveRuntimeAsset("win32", "x64")).toMatchObject({
      os: "windows",
      file: "claude-agent-acp-windows-x64.zip",
      format: "zip",
    });
    expect(resolveRuntimeAsset("darwin", "arm64")?.file).toBe(
      "claude-agent-acp-darwin-arm64.zip",
    );
    expect(resolveRuntimeAsset("linux", "x64")?.file).toBe(
      "claude-agent-acp-linux-x64.tar.gz",
    );
    expect(resolveRuntimeAsset("linux", "arm64", true)?.file).toBe(
      "claude-agent-acp-linux-arm64-musl.tar.gz",
    );
  });

  it("不支持的平台返回 null", () => {
    expect(resolveRuntimeAsset("freebsd", "x64")).toBeNull();
    expect(resolveRuntimeAsset("linux", "ia32")).toBeNull();
  });

  it("下载地址指向固定版本的可执行文件名", () => {
    const asset = resolveRuntimeAsset("win32", "x64");
    expect(asset).not.toBeNull();
    expect(runtimeDownloadUrl(asset!)).toContain(`/download/${ACP_RUNTIME_TAG}/`);
    expect(runtimeDownloadUrl(asset!)).toContain("claude-agent-acp-windows-x64.zip");
    expect(runtimeExecutableName("win32")).toBe("claude-agent-acp.exe");
    expect(runtimeExecutableName("darwin")).toBe("claude-agent-acp");
  });
});

describe("ACP 环境变量自动注入", () => {
  it("DeepSeek 走 Anthropic 兼容入口并复用密钥", () => {
    const env = buildAcpEnv(llmWith("deepseek", { deepseek: "sk-ds" }));
    expect(env.ANTHROPIC_BASE_URL).toBe("https://api.deepseek.com/anthropic");
    expect(env.ANTHROPIC_API_KEY).toBe("sk-ds");
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe("sk-ds");
    expect(env.ANTHROPIC_MODEL).toBe("deepseek-flash");
    expect(env.OPENAI_API_KEY).toBe("sk-ds");
  });

  it("Anthropic 预设使用自己的密钥", () => {
    const env = buildAcpEnv(llmWith("anthropic", { anthropic: "sk-an" }));
    expect(env.ANTHROPIC_API_KEY).toBe("sk-an");
    expect(env.ANTHROPIC_BASE_URL).toBe("https://api.anthropic.com");
  });

  it("没有密钥时不注入伪造凭证", () => {
    const env = buildAcpEnv(llmWith("deepseek", {}));
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("acp.env 可作为手动覆盖", () => {
    const env = buildAcpEnv(
      llmWith("deepseek", { deepseek: "sk-ds" }, { acp: { env: "ANTHROPIC_MODEL=custom-model" } }),
    );
    expect(env.ANTHROPIC_MODEL).toBe("custom-model");
  });

  it("DeepSeek Harness 注入 DEEPSEEK_API_KEY 并关闭遥测", () => {
    const env = buildRuntimeEnv(llmWith("deepseek", { deepseek: "sk-ds" }), "deepseek-harness");
    expect(env.DEEPSEEK_API_KEY).toBe("sk-ds");
    expect(env.DSH_TELEMETRY_MODE).toBe("DISABLED");
  });
});

describe("DeepSeek Harness 便携 Node 资源", () => {
  it("按平台映射 Node 压缩包", () => {
    expect(resolveNodeAsset("win32", "x64")).toMatchObject({
      file: "node-v22.20.0-win-x64.zip",
      folder: "node-v22.20.0-win-x64",
      format: "zip",
    });
    expect(resolveNodeAsset("darwin", "arm64")?.file).toBe(
      "node-v22.20.0-darwin-arm64.tar.gz",
    );
    expect(resolveNodeAsset("linux", "x64")?.format).toBe("tar.gz");
    expect(resolveNodeAsset("freebsd", "x64")).toBeNull();
  });

  it("镜像列表包含国内源并指向固定版本", () => {
    const asset = resolveNodeAsset("win32", "x64")!;
    const urls = nodeDownloadUrls(asset);
    expect(urls[0]).toContain("cdn.npmmirror.com");
    expect(urls.every((url) => url.includes("/v22.20.0/"))).toBe(true);
  });
});
