import { describe, expect, it } from "vitest";
import {
  appendExploreReview,
  appendExploreReviewRounds,
  buildAskPrompt,
  buildExplorePrompt,
  buildGrillEvaluatePrompt,
  buildGrillPrompt,
  cloneExploreMeta,
  countExploreReviewRounds,
  EXPLORE_PROPERTY,
  EXPLORE_REVIEW_MARKER,
  exploreDraftFileName,
  extractExploreReview,
  formatWikiTopics,
  MAX_EXPLORE_QUESTIONS,
  normalizeExploreMeta,
  hasExploreMarker,
  isExploreFrontmatter,
  parseExploreEssay,
  parseQuestions,
  renderExploreChatEntry,
  renderExploreNote,
  renderExploreReview,
  stripExploreReview,
} from "../src/features/wiki/logic/explore";
import { SessionStore } from "../src/features/wiki/llm/sessions";
import type { ExploreRound } from "../src/features/wiki/llm/types";

const AT = new Date(2026, 11, 8, 17, 45, 30).getTime();

function round(kind: ExploreRound["kind"], questions: string[], ai: string): ExploreRound {
  return { kind, at: AT, questions, answers: kind === "grill" ? ["大概懂了"] : [], ai };
}

describe("/explore 短篇生成", () => {
  it("指定主题与随机主题的提示词不同，随机时带上避重标题", () => {
    const specified = buildExplorePrompt({ topic: "量子纠缠", avoidTitles: [], at: AT });
    expect(specified).toContain("主题：量子纠缠");
    expect(specified).not.toContain("随机挑一个");

    const random = buildExplorePrompt({
      topic: "  ",
      avoidTitles: ["熵增", "海洋"],
      at: AT,
    });
    expect(random).toContain("随机挑一个");
    expect(random).toContain("熵增、海洋");
  });

  it("随机主题优先从已有 Wiki 页面延伸，没有 Wiki 内容才退回自由随机", () => {
    const grounded = buildExplorePrompt({
      topic: "",
      avoidTitles: [],
      at: AT,
      wikiTopics: [
        { title: "瑞利散射", tags: ["物理", "光学"] },
        { title: "潮汐锁定" },
        { title: "  瑞利散射  " },
      ],
    });
    expect(grounded).toContain("已有 Wiki 页面（共 2 个）");
    expect(grounded).toContain("- 瑞利散射（标签：物理、光学）");
    expect(grounded).toContain("- 潮汐锁定");
    expect(grounded).not.toContain("随机挑一个");
    expect(grounded).toContain("正文必须写出页面里没有的新知识");

    const fallback = buildExplorePrompt({ topic: "", avoidTitles: [], at: AT, wikiTopics: [] });
    expect(fallback).toContain("随机挑一个");

    // 指定主题时不带候选清单，避免提示词被无关内容撑大
    const specified = buildExplorePrompt({
      topic: "熵",
      avoidTitles: [],
      at: AT,
      wikiTopics: [{ title: "瑞利散射" }],
    });
    expect(specified).not.toContain("已有 Wiki 页面");
  });

  it("候选清单去重、限制条数与每页标签数", () => {
    const lines = formatWikiTopics(
      [
        { title: "A", tags: ["t1", "t2", "t3", "t4"] },
        { title: "A" },
        { title: "B" },
        { title: "C" },
      ],
      2,
    );
    expect(lines).toEqual(["- A（标签：t1、t2、t3）", "- B"]);
    expect(formatWikiTopics([{ title: "  " }])).toEqual([]);
  });

  it("对话消息只保留短篇入口，不塞全文", () => {
    const entry = renderExploreChatEntry({
      path: "AWiki/drafts/20261208-潮汐.md",
      title: "潮汐",
    });
    expect(entry).toContain("[[AWiki/drafts/20261208-潮汐.md|潮汐]]");
    expect(entry).toContain("右键本条消息");
    expect(entry.length).toBeLessThan(120);
  });

  it("解析一级标题与正文，兼容代码围栏", () => {
    const essay = parseExploreEssay("# 为什么天空是蓝的\n\n因为瑞利散射。", "光");
    expect(essay).toEqual({ title: "为什么天空是蓝的", body: "因为瑞利散射。" });

    const fenced = parseExploreEssay("```markdown\n# 潮汐\n\n月球引力。\n```", "月球");
    expect(fenced.title).toBe("潮汐");
    expect(fenced.body).toContain("月球引力");
  });

  it("没有标题时用主题兜底，不丢正文", () => {
    const essay = parseExploreEssay("正文没有标题。", "黑洞");
    expect(essay).toEqual({ title: "探索：黑洞", body: "正文没有标题。" });
  });

  it("生成草稿笔记与可排序的文件名，并带可识别的 frontmatter 属性", () => {
    const note = renderExploreNote({ title: "潮汐", body: "月球引力。" }, "", AT);
    expect(note.startsWith(`---\n${EXPLORE_PROPERTY}: true\n---\n`)).toBe(true);
    expect(note).toContain("# 潮汐");
    expect(note).toContain("探索主题：随机探索");
    expect(note).toContain("2026-12-08 17:45");
    expect(note).toContain("月球引力。");
    expect(hasExploreMarker(note)).toBe(true);

    expect(exploreDraftFileName("为什么天空是蓝的？", AT)).toBe("20261208-为什么天空是蓝的.md");
  });

  it("识别探索标记属性，普通笔记与关闭的标记不识别", () => {
    expect(hasExploreMarker("---\nobplugin-explore: true\n---\n# 标题")).toBe(true);
    expect(hasExploreMarker("---\nobplugin-explore: TRUE\n---\n# 标题")).toBe(true);
    expect(hasExploreMarker("---\nobplugin-explore: false\n---\n# 标题")).toBe(false);
    expect(hasExploreMarker("---\nobplugin-explore: true\n---\n# 标题")).toBe(true);
    expect(hasExploreMarker("# 标题\n\n没有属性")).toBe(false);
    expect(hasExploreMarker("---\ntitle: 标题\n---\n# 标题")).toBe(false);

    expect(isExploreFrontmatter({ [EXPLORE_PROPERTY]: true })).toBe(true);
    expect(isExploreFrontmatter({ [EXPLORE_PROPERTY]: "true" })).toBe(true);
    expect(isExploreFrontmatter({ [EXPLORE_PROPERTY]: "false" })).toBe(false);
    expect(isExploreFrontmatter({})).toBe(false);
    expect(isExploreFrontmatter(null)).toBe(false);
  });
});

describe("/explore 问答解析", () => {
  it("去掉编号、列表符号与加粗前缀，最多保留 3 条", () => {
    const raw = [
      "1. **原理**：为什么会这样？",
      "- 第二个问题？",
      "3、第三个问题",
      "4. 超出上限的问题",
      "",
    ].join("\n");
    expect(parseQuestions(raw)).toEqual([
      "为什么会这样？",
      "第二个问题？",
      "第三个问题",
    ]);
    expect(parseQuestions(raw, 2)).toHaveLength(2);
    expect(parseQuestions("\n\n")).toEqual([]);
  });

  it("上限常量与提示词保持一致", () => {
    expect(MAX_EXPLORE_QUESTIONS).toBe(3);
    const prompt = buildAskPrompt("潮汐", "月球引力。", ["为什么？"]);
    expect(prompt).toContain("最多 3 条");
    expect(prompt).toContain("1. 为什么？");

    const grill = buildGrillPrompt("潮汐", "月球引力。");
    expect(grill).toContain("不要给出答案");
    expect(grill).toContain("`1. `");

    const evaluate = buildGrillEvaluatePrompt("潮汐", "月球引力。", [
      { question: "为什么？", answer: "因为引力" },
    ]);
    expect(evaluate).toContain("因为引力");
    expect(evaluate).toContain("有遗漏");
  });
});

describe("/explore 复盘写回", () => {
  const rounds = [
    round("ask", ["为什么？"], "因为这样。"),
    round("grill", ["还有呢？"], "有遗漏：还差一个例子。"),
  ];

  it("渲染问答与作答，保留原文", () => {
    const review = renderExploreReview(rounds);
    expect(review).toContain(EXPLORE_REVIEW_MARKER);
    expect(review).toContain("## 学与问（探索闭环）");
    expect(review).toContain("### 第 1 轮 · 提问");
    expect(review).toContain("### 第 2 轮 · 拷打");
    expect(review).toContain("因为这样。");

    const note = appendExploreReview("# 潮汐\n\n正文。", rounds);
    expect(note.startsWith("# 潮汐\n\n正文。")).toBe(true);
    expect(appendExploreReview(note, rounds)).toBe(note);
    expect(stripExploreReview(note)).toBe("# 潮汐\n\n正文。");
  });

  it("追加新轮次时重建整段，不产生重复标题", () => {
    const first = appendExploreReview("原文", rounds.slice(0, 1));
    const second = appendExploreReview(first, rounds);
    expect(second.split("## 学与问（探索闭环）")).toHaveLength(2);
    expect(second).toContain("### 第 2 轮 · 拷打");
  });

  it("只追加新轮次时保留已有复盘段并续编号，不依赖旧会话", () => {
    const note = renderExploreNote({ title: "潮汐", body: "月球引力。" }, "", AT);
    const first = appendExploreReviewRounds(note, rounds.slice(0, 1));
    expect(first).toContain(EXPLORE_REVIEW_MARKER);
    expect(first).toContain("### 第 1 轮 · 提问");
    expect(first).toContain("因为这样。");
    expect(first).toContain(`${EXPLORE_PROPERTY}: true`);

    const second = appendExploreReviewRounds(first, rounds.slice(1));
    expect(second.split("## 学与问（探索闭环）")).toHaveLength(2);
    expect(second).toContain("### 第 1 轮 · 提问");
    expect(second).toContain("### 第 2 轮 · 拷打");
    expect(second).toContain("因为这样。");
    expect(second).toContain("有遗漏：还差一个例子。");
    expect(countExploreReviewRounds(extractExploreReview(second) ?? "")).toBe(2);

    // 空轮次不改动原文
    expect(appendExploreReviewRounds(second, [])).toBe(second);
  });
});

describe("/explore 会话元数据", () => {
  it("校验持久化数据，坏数据被丢弃", () => {
    const meta = normalizeExploreMeta({
      path: "AWiki/drafts/20261208-174530-潮汐.md",
      title: "潮汐",
      rounds: [round("ask", ["为什么？"], "答案")],
      written: 1,
    });
    expect(meta).not.toBeNull();
    expect(meta?.rounds[0].kind).toBe("ask");

    expect(normalizeExploreMeta({ path: "", title: "潮汐" })).toBeNull();
    expect(normalizeExploreMeta({ path: "../x.md", title: "潮汐" })).toBeNull();
  });

  it("校验并保留未提交的 grill 题组与作答草稿", () => {
    const meta = normalizeExploreMeta({
      path: "AWiki/drafts/a.md",
      title: "潮汐",
      pendingGrill: {
        at: 123,
        questions: [" 问题一？ ", "", "问题二？", "问题三？", "超出上限的问题"],
        answers: ["草稿一", "草稿二"],
      },
    });
    expect(meta?.pendingGrill?.at).toBe(123);
    expect(meta?.pendingGrill?.questions).toEqual(["问题一？", "问题二？", "问题三？"]);
    expect(meta?.pendingGrill?.answers).toEqual(["草稿一", "草稿二"]);

    expect(
      normalizeExploreMeta({
        path: "AWiki/drafts/a.md",
        title: "潮汐",
        pendingGrill: { questions: ["   "] },
      })?.pendingGrill,
    ).toBeUndefined();

    const clone = cloneExploreMeta(meta!);
    clone.pendingGrill?.questions.push("新题");
    clone.pendingGrill?.answers.push("新草稿");
    expect(meta?.pendingGrill?.questions).toHaveLength(3);
    expect(meta?.pendingGrill?.answers).toHaveLength(2);
  });

  it("分支与快照不会让会话共享 rounds 引用", () => {
    const clone = cloneExploreMeta({
      path: "AWiki/drafts/a.md",
      title: "A",
      rounds: [round("ask", ["为什么？"], "答案")],
      written: 0,
    });
    clone.rounds[0].questions.push("新问题");
    expect(clone.rounds[0].questions).toHaveLength(2);
  });

  it("会话落盘往返保留 explore 标记与元数据", () => {
    const store = new SessionStore(() => AT, () => "fixed-id");
    const session = store.create("新对话", "api:deepseek");
    store.append(session.id, {
      role: "user",
      content: "/explore 潮汐",
    });
    store.append(session.id, {
      role: "assistant",
      content: "短篇正文",
      kind: "explore",
      explore: {
        path: "AWiki/drafts/a.md",
        title: "潮汐",
        rounds: [round("ask", ["为什么？"], "答案")],
        written: 0,
      },
    });

    const restored = SessionStore.fromSnapshot(JSON.parse(JSON.stringify(store.toSnapshot())));
    const message = restored.active()?.messages[1];
    expect(message?.kind).toBe("explore");
    expect(message?.explore?.title).toBe("潮汐");
    expect(message?.explore?.rounds[0].questions).toEqual(["为什么？"]);
  });

  it("独立探索会话的 explorePath 随会话落盘往返", () => {
    const store = new SessionStore(() => AT, () => "dedicated");
    const session = store.create("探索：潮汐", "api:deepseek", "AWiki/drafts/a.md");
    store.append(session.id, {
      role: "assistant",
      content: "入口",
      kind: "explore",
      explore: {
        path: "AWiki/drafts/a.md",
        title: "潮汐",
        rounds: [],
        written: 0,
        pendingGrill: { at: AT, questions: ["为什么会涨潮？"], answers: ["月球引力"] },
      },
    });
    const restored = SessionStore.fromSnapshot(JSON.parse(JSON.stringify(store.toSnapshot())));
    const active = restored.active();
    expect(active?.explorePath).toBe("AWiki/drafts/a.md");
    expect(active?.messages[0].explore?.pendingGrill?.questions).toEqual(["为什么会涨潮？"]);
    expect(active?.messages[0].explore?.pendingGrill?.answers).toEqual(["月球引力"]);
  });
});
