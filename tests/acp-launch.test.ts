import { describe, expect, it } from "vitest";
import { buildLaunchConfig, parseEnv, splitArgs } from "../src/features/wiki/llm/acp/launch";

describe("ACP 启动配置", () => {
  it("按空白拆参数", () => {
    expect(splitArgs("a b  c")).toEqual(["a", "b", "c"]);
  });

  it("支持引号包裹", () => {
    expect(splitArgs(`-y "some package" 'x y'`)).toEqual(["-y", "some package", "x y"]);
  });

  it("忽略空参数", () => {
    expect(splitArgs("   ")).toEqual([]);
  });

  it("解析环境变量并忽略注释", () => {
    expect(parseEnv("# c\nA=1\nB = two \n\nbad")).toEqual({ A: "1", B: "two" });
  });

  it("组装启动配置", () => {
    const config = buildLaunchConfig({
      command: " npx ",
      args: "-y pkg",
      env: "K=V",
      timeoutMs: 1000,
    });
    expect(config).toEqual({
      command: "npx",
      args: ["-y", "pkg"],
      env: { K: "V" },
      timeoutMs: 1000,
    });
  });
});
