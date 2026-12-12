import { describe, expect, it } from "vitest";
import { messageRowState, sameRowState } from "../src/features/wiki/ui/message-row";
import type { ChatMessage } from "../src/features/wiki/llm/types";

const user = (content: string, at = 1): ChatMessage => ({ role: "user", content, at });
const assistant = (content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  role: "assistant",
  content,
  at: 2,
  ...extra,
});

describe("对话消息行的增量渲染判断", () => {
  it("内容完全相同才不需要重建", () => {
    const a = messageRowState(assistant("你好"), undefined, "");
    const b = messageRowState(assistant("你好"), undefined, "");
    expect(sameRowState(a, b)).toBe(true);
    expect(sameRowState(a, messageRowState(assistant("你好！"), undefined, ""))).toBe(false);
  });

  it("探索短篇的问答轮次与已写回数量变化时重建", () => {
    const meta = { path: "drafts/a.md", title: "潮汐", rounds: [], written: 0 };
    const before = messageRowState(assistant("入口", { kind: "explore", explore: meta }), undefined, "");
    const after = messageRowState(
      assistant("入口", {
        kind: "explore",
        explore: { ...meta, rounds: [{ kind: "ask", at: 1, questions: [], answers: [], ai: "" }] },
      }),
      undefined,
      "",
    );
    expect(sameRowState(before, after)).toBe(false);
  });

  it("用户消息的操作按钮依赖下一条助手消息", () => {
    const base = messageRowState(user("问题"), assistant("答"), "00");
    const pending = messageRowState(user("问题"), assistant(""), "00");
    const done = messageRowState(user("问题"), assistant("答完了"), "00");
    expect(sameRowState(base, done)).toBe(false);
    expect(sameRowState(base, pending)).toBe(false);
    // ingest / explore 结果消息不显示这些按钮，kind 变化要重建
    const ingested = messageRowState(user("问题"), assistant("答", { kind: "ingest" }), "00");
    expect(sameRowState(base, ingested)).toBe(false);
  });

  it("助手消息不受后续消息影响", () => {
    const a = messageRowState(assistant("答"), undefined, "");
    const b = messageRowState(assistant("答"), user("继续"), "");
    expect(sameRowState(a, b)).toBe(true);
  });

  it("外部因素（生成状态 / 快照历史）变化时重建", () => {
    const a = messageRowState(user("问题"), assistant("答"), "10");
    const b = messageRowState(user("问题"), assistant("答"), "00");
    expect(sameRowState(a, b)).toBe(false);
  });

  it("时间标签与会话落盘字段缺失时按默认值比较", () => {
    const noTime: ChatMessage = { role: "assistant", content: "答" };
    const a = messageRowState(noTime, undefined, "");
    const b = messageRowState({ ...noTime }, undefined, "");
    expect(a.at).toBe(0);
    expect(sameRowState(a, b)).toBe(true);
  });
});
