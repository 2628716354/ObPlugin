import { describe, expect, it } from "vitest";
import { DEFAULT_SESSION_TITLE, SessionStore } from "../src/features/wiki/llm/sessions";

function createStore(): SessionStore {
  let tick = 0;
  let seq = 0;
  return new SessionStore(
    () => (tick += 1),
    () => `id-${++seq}`,
  );
}

describe("SessionStore", () => {
  it("创建会话后自动激活，默认标题", () => {
    const store = createStore();
    const session = store.create();

    expect(store.active()?.id).toBe(session.id);
    expect(session.title).toBe(DEFAULT_SESSION_TITLE);
    expect(store.list()).toHaveLength(1);
  });

  it("首条用户消息自动成为标题", () => {
    const store = createStore();
    const session = store.create();
    store.append(session.id, { role: "user", content: "## 帮我总结这篇笔记的内容" });

    expect(store.get(session.id)?.title).toBe("帮我总结这篇笔记的内容");
  });

  it("重命名、截断与删除", () => {
    const store = createStore();
    const first = store.create();
    store.append(first.id, { role: "user", content: "q1" });
    store.append(first.id, { role: "assistant", content: "a1" });

    store.rename(first.id, "新标题");
    expect(store.get(first.id)?.title).toBe("新标题");

    store.truncate(first.id, 1);
    expect(
      store.get(first.id)?.messages.map(({ role, content }) => ({ role, content })),
    ).toEqual([{ role: "user", content: "q1" }]);

    const second = store.create();
    store.setActive(first.id);
    store.remove(first.id);
    expect(store.list()).toHaveLength(1);
    expect(store.active()?.id).toBe(second.id);
  });

  it("fork 复制指定位置前的消息并激活新会话", () => {
    const store = createStore();
    const session = store.create("原会话");
    store.append(session.id, { role: "user", content: "q1" });
    store.append(session.id, { role: "assistant", content: "a1" });
    store.append(session.id, { role: "user", content: "q2" });

    const fork = store.fork(session.id, 2);
    expect(fork).not.toBeNull();
    expect(fork?.messages).toHaveLength(2);
    expect(fork?.forkFrom).toEqual({ sessionId: session.id, messageIndex: 2 });
    expect(store.active()?.id).toBe(fork?.id);
  });

  it("快照序列化与恢复", () => {
    const store = createStore();
    const session = store.create();
    store.append(session.id, { role: "user", content: "你好" });
    store.append(session.id, { role: "assistant", content: "你好！" });

    const snapshot = JSON.parse(JSON.stringify(store.toSnapshot())) as unknown;
    const restored = SessionStore.fromSnapshot(snapshot);

    expect(restored.list()).toHaveLength(1);
    expect(restored.active()?.messages.map(({ role, content }) => ({ role, content }))).toEqual([
      { role: "user", content: "你好" },
      { role: "assistant", content: "你好！" },
    ]);
  });

  it("非法快照被安全丢弃", () => {
    const restored = SessionStore.fromSnapshot({
      activeId: "missing",
      sessions: [
        null,
        1,
        { id: "" },
        {
          id: "x",
          messages: [
            { role: "bad", content: 1 },
            { role: "user", content: "ok" },
          ],
        },
      ],
    });

    expect(restored.list()).toHaveLength(1);
    expect(restored.list()[0].messages).toEqual([{ role: "user", content: "ok" }]);
    expect(restored.active()?.id).toBe("x");
  });

  it("空快照返回空 store", () => {
    expect(SessionStore.fromSnapshot(null).list()).toEqual([]);
    expect(SessionStore.fromSnapshot("broken").active()).toBeNull();
  });

  it("会话各自记住后端并在快照中恢复", () => {
    const store = createStore();
    const first = store.create(undefined, "api:deepseek");
    const second = store.create(undefined, "acp:deepseek-harness");

    store.setBackend(first.id, "acp:claude-code");
    expect(store.get(first.id)?.backend).toBe("acp:claude-code");
    expect(store.get(second.id)?.backend).toBe("acp:deepseek-harness");

    const fork = store.fork(first.id, 0);
    expect(fork?.backend).toBe("acp:claude-code");

    const restored = SessionStore.fromSnapshot(JSON.parse(JSON.stringify(store.toSnapshot())));
    expect(restored.get(first.id)?.backend).toBe("acp:claude-code");
    expect(restored.get(second.id)?.backend).toBe("acp:deepseek-harness");
  });

  it("非法后端 id 在恢复时被忽略", () => {
    const restored = SessionStore.fromSnapshot({
      sessions: [
        { id: "a", backend: "invalid" },
        { id: "b", backend: "api:" },
        { id: "c", backend: "acp:claude-code" },
      ],
    });
    expect(restored.get("a")?.backend).toBeUndefined();
    expect(restored.get("b")?.backend).toBeUndefined();
    expect(restored.get("c")?.backend).toBe("acp:claude-code");
  });

  it("追加消息时记录时间，落盘往返后保留", () => {
    const store = createStore();
    const session = store.create();
    const message = store.append(session.id, { role: "user", content: "你好" });

    expect(message?.at).toBeGreaterThan(0);
    const restored = SessionStore.fromSnapshot(JSON.parse(JSON.stringify(store.toSnapshot())));
    expect(restored.get(session.id)?.messages[0].at).toBe(message?.at);
  });

  it("旧会话没有时间字段时不补造时间", () => {
    const restored = SessionStore.fromSnapshot({
      sessions: [{ id: "old", messages: [{ role: "user", content: "旧消息" }] }],
    });
    expect(restored.get("old")?.messages[0].at).toBeUndefined();
  });

  it("恢复旧探索消息时把短篇全文压缩成右键入口", () => {
    const restored = SessionStore.fromSnapshot({
      sessions: [
        {
          id: "s1",
          messages: [
            { role: "user", content: "/explore 潮汐" },
            {
              role: "assistant",
              kind: "explore",
              content: "# 潮汐\n\n很长很长的正文……\n\n---\n📄 已写入 [[AWiki/drafts/20261208-潮汐.md|潮汐]] · 右键本条消息可提问",
              explore: { path: "AWiki/drafts/20261208-潮汐.md", title: "潮汐", rounds: [] },
            },
          ],
        },
      ],
    });

    const message = restored.get("s1")?.messages[1];
    expect(message?.explore?.title).toBe("潮汐");
    expect(message?.content).toContain("[[AWiki/drafts/20261208-潮汐.md|潮汐]]");
    expect(message?.content).toContain("右键本条消息");
    expect(message?.content).not.toContain("很长很长的正文");
  });
});
