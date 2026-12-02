import { describe, expect, it } from "vitest";
import { JsonLineDecoder, extractCliText } from "../src/features/wiki/llm/cli/stream";

describe("CLI stream-json 解析", () => {
  it("跨 chunk 拆行并忽略坏行", () => {
    const decoder = new JsonLineDecoder();
    const first = decoder.push(
      '{"type":"assistant","message":{"content":[{"type":"text","text":"你',
    );
    expect(first).toHaveLength(0);
    const second = decoder.push('好"}]}}\n{"type":"result","result":"完成"}\n');
    expect(second).toHaveLength(2);
    expect(extractCliText("claude", second[0])).toBe("你好");
    expect(extractCliText("claude", second[1])).toBe("完成");
  });

  it("CRLF 与残留半行在 flush 时解析", () => {
    const decoder = new JsonLineDecoder();
    expect(decoder.push('{"type":"result","result":"OK"}\r\n')).toHaveLength(1);
    decoder.push('{"type":"result"');
    expect(decoder.flush()).toEqual([]);
  });

  it("Codex agent_message 事件提取文本", () => {
    const event = { type: "item.completed", item: { type: "agent_message", text: "hello" } };
    expect(extractCliText("codex", event)).toBe("hello");
  });

  it("没有文本的事件返回 null", () => {
    expect(extractCliText("claude", { type: "tool_use" })).toBeNull();
    expect(extractCliText("codex", { type: "item.completed", item: { type: "command" } })).toBeNull();
  });
});
