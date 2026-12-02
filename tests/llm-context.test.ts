import { describe, expect, it } from "vitest";
import { buildContext, estimateTokens } from "../src/features/wiki/llm/context";
import type { ChatMessage } from "../src/features/wiki/llm/types";

describe("estimateTokens", () => {
  it("空文本为 0，中文按 1 token/字，其他字符按 4 字符 1 token", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("你好世界")).toBe(4);
    expect(estimateTokens("abc你")).toBe(2);
  });
});

describe("buildContext", () => {
  const system: ChatMessage = { role: "system", content: "系统" };

  it("裁剪最旧消息，保留系统消息与最近对话", () => {
    const messages: ChatMessage[] = [
      system,
      { role: "user", content: "a".repeat(40) }, // 10
      { role: "assistant", content: "b".repeat(40) }, // 10
      { role: "user", content: "c".repeat(40) }, // 10
      { role: "assistant", content: "d".repeat(40) }, // 10
      { role: "user", content: "最近" }, // 2
    ];

    // 系统 2，剩余 25：从末尾保留 2 + 10 + 10，再往前一条 10 放不下
    const result = buildContext(messages, 27);
    expect(result[0]).toEqual(system);
    expect(result).toHaveLength(4);
    expect(result[1]).toEqual({ role: "user", content: "c".repeat(40) });
    expect(result[3]).toEqual({ role: "user", content: "最近" });
  });

  it("最新一条即使超出预算也会保留", () => {
    const messages: ChatMessage[] = [{ role: "user", content: "x".repeat(400) }];
    expect(buildContext(messages, 1)).toEqual(messages);
  });

  it("裁剪后若以 assistant 开头则丢弃，保证首条为 user", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "a".repeat(40) }, // 10
      { role: "assistant", content: "b".repeat(40) }, // 10
      { role: "user", content: "最近" }, // 2
    ];

    // 预算 12：保留 assistant(10) + user(2)，assistant 开头被丢弃
    expect(buildContext(messages, 12)).toEqual([{ role: "user", content: "最近" }]);
  });

  it("没有对话消息时仍返回系统消息", () => {
    expect(buildContext([system], 10)).toEqual([system]);
  });

  it("不修改入参，返回独立对象", () => {
    const messages: ChatMessage[] = [
      system,
      { role: "user", content: "你好" },
    ];
    const result = buildContext(messages, 100);
    result[0].content = "被改过";

    expect(system.content).toBe("系统");
    expect(messages[1]).toEqual({ role: "user", content: "你好" });
  });
});
