import { describe, expect, it } from "vitest";
import { clampLlmNumbers } from "../src/core/settings/llm-fields";
import { buildIngestPrompt } from "../src/features/wiki/logic/ingest";
import {
  changeOf,
  errorMessage,
  formatChangeStat,
  formatMessageTime,
  formatTokenCount,
  isTaskCancelled,
  makeIngestId,
  pageChangeLabel,
  snapshotOf,
  stripAgentNoise,
  TaskCancelledError,
} from "../src/features/wiki/ui/chat-utils";

describe("消息时间标签", () => {
  it("始终带年月日与时分", () => {
    expect(formatMessageTime(new Date(2026, 11, 8, 9, 5).getTime())).toBe("2026-12-08 09:05");
  });

  it("补零到两位", () => {
    expect(formatMessageTime(new Date(2026, 0, 2, 3, 4).getTime())).toBe("2026-01-02 03:04");
  });

  it("非法时间返回空串", () => {
    expect(formatMessageTime(Number.NaN)).toBe("");
  });
});

describe("任务取消判定", () => {
  it("只认哨兵错误，普通错误不算取消", () => {
    expect(isTaskCancelled(new TaskCancelledError())).toBe(true);
    expect(isTaskCancelled(new Error("已取消执行"))).toBe(false);
    expect(isTaskCancelled("已取消执行")).toBe(false);
    expect(isTaskCancelled(null)).toBe(false);
  });
});

describe("LLM 数值夹紧（主面板与高级弹窗共用）", () => {
  it("越界值夹紧到范围", () => {
    const target = { temperature: 0.7, maxTokens: 4096, contextTokenBudget: 1000000 };
    clampLlmNumbers(target, { temperature: "5", maxTokens: "999999", contextTokenBudget: "10" });
    expect(target).toEqual({ temperature: 2, maxTokens: 131072, contextTokenBudget: 1000 });
  });

  it("非数字保持原值，maxTokens 取整", () => {
    const target = { temperature: 0.7, maxTokens: 4096, contextTokenBudget: 8000 };
    clampLlmNumbers(target, {
      temperature: "abc",
      maxTokens: "1234.7",
      contextTokenBudget: "",
    });
    expect(target).toEqual({ temperature: 0.7, maxTokens: 1235, contextTokenBudget: 8000 });
  });
});

describe("对话视图纯函数", () => {
  it("令牌数缩写", () => {
    expect(formatTokenCount(1500)).toBe("1.5k");
    expect(formatTokenCount(2_400_000)).toBe("2.4m");
    expect(formatTokenCount(42)).toBe("42");
  });

  it("过滤上游噪声但保留正常段落", () => {
    const noisy = "正常回答\n\nWarning: Claude Code auto-mode-classifier-billing ...\n\n结论";
    expect(stripAgentNoise(noisy)).toBe("正常回答\n\n结论");
    expect(stripAgentNoise("普通文本")).toBe("普通文本");
  });

  it("diff 统计与页面快照", () => {
    const change = changeOf("wiki/a.md", "旧\n保留", "旧\n新\n保留");
    expect(change.path).toBe("wiki/a.md");
    expect(change.added).toBe(1);
    expect(change.removed).toBe(0);
    expect(snapshotOf([{ path: "a", content: "1" }])).toEqual({ a: "1" });
  });

  it("改动标记与 id", () => {
    expect(pageChangeLabel({ action: "create" } as never)).toBe("新建");
    expect(pageChangeLabel({ action: "append" } as never)).toBe("更新");
    expect(formatChangeStat({ added: 2, removed: 1 })).toBe(" `+2 / -1`");
    expect(makeIngestId()).toMatch(/^[0-9a-z]+$/);
    expect(errorMessage(new Error("boom"))).toBe("boom");
  });
});

describe("直连 ingest 提示词", () => {
  const options = { enabled: true, max: 5, existingTags: ["主题", "历史"] };

  it("带标签时输出标签规则与已有标签", () => {
    const prompt = buildIngestPrompt("raw/笔记.md", "笔记正文", options, undefined, ["wiki/a.md | 标题 | 主题"]);
    expect(prompt).toContain("tags 每页 2~5 个");
    expect(prompt).toContain("主题、历史");
    expect(prompt).toContain("wiki/a.md | 标题 | 主题");
    expect(prompt).toContain("笔记正文");
  });

  it("关闭标签与分段场景", () => {
    const prompt = buildIngestPrompt(
      "raw/长文.md",
      "片段正文",
      { ...options, enabled: false },
      { index: 2, total: 4 },
    );
    expect(prompt).toContain("不要生成标签");
    expect(prompt).toContain("第 2/4 段");
    expect(prompt).toContain("最多 2 个页面");
  });

  it("补反向链接、矛盾标注与建页粒度规则", () => {
    const prompt = buildIngestPrompt("raw/笔记.md", "笔记正文", options);
    expect(prompt).toContain("回补指向新页面");
    expect(prompt).toContain("> [!contradiction]");
    expect(prompt).toContain("建页粒度");
    expect(prompt).toContain("删掉这一页会丢什么");
  });
});
