import { describe, expect, it } from "vitest";
import {
  appendExploreReview,
  appendExploreReviewRounds,
  buildAskPrompt,
  buildExplainPrompt,
  buildExplorePrompt,
  buildExploreReformatPrompt,
  buildGrillEvaluatePrompt,
  buildGrillPrompt,
  cloneExploreMeta,
  countExploreReviewRounds,
  deriveMasteryLevel,
  EXPLORE_PROPERTY,
  EXPLORE_REVIEW_MARKER,
  exploreDraftFileName,
  exploreFormatRequirements,
  extractExploreReview,
  formatMasterySummary,
  formatWikiTopics,
  MAX_EXPLORE_QUESTIONS,
  MAX_MASTERY_POINTS,
  masteryLevelLabel,
  normalizeExploreMastery,
  normalizeExploreMeta,
  hasExploreMarker,
  isExploreFrontmatter,
  parseExploreEssay,
  parseGrillEvaluation,
  parseQuestions,
  renderExploreChatEntry,
  renderExploreNote,
  renderExploreReview,
  replaceExploreEssayBody,
  stripExploreReview,
  updateExploreMastery,
} from "../src/features/wiki/logic/explore";
import { SessionStore } from "../src/features/wiki/llm/sessions";
import type { ExploreMastery, ExploreRound } from "../src/features/wiki/llm/types";

const AT = new Date(2026, 11, 8, 17, 45, 30).getTime();

function round(kind: ExploreRound["kind"], questions: string[], ai: string): ExploreRound {
  return { kind, at: AT, questions, answers: kind === "grill" ? ["大概懂了"] : [], ai };
}

describe("/explore 短篇生成", () => {
  it("指定主题与随机主题的提示词不同，随机时带上避重标题", () => {
    const specified = buildExplorePrompt({ topic: "量子纠缠", avoidTitles: [], at: AT });
    expect(specified).toContain("主题：量子纠缠");
    expect(specified).not.toContain("随机挑一个");
    expect(specified).toContain("## 问题");
    expect(specified).toContain("## 尝试");
    expect(specified).toContain("## 解决");
    expect(specified).toContain("## 为什么这样解决");
    expect(specified).toContain("不要编造");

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

  it("调整格式与生成共用同一份格式要求，只替换正文并保留元数据与复盘", () => {
    const requirements = exploreFormatRequirements();
    const generated = buildExplorePrompt({ topic: "量子纠缠", avoidTitles: [], at: AT });
    const reformat = buildExploreReformatPrompt("旧标题", "旧正文");
    for (const line of requirements) {
      expect(generated).toContain(line);
      expect(reformat).toContain(line);
    }
    expect(generated).toContain("「问题点」");
    expect(generated).toContain("「目标」");
    expect(generated).toContain("| 尝试 | 做法 | 卡点 |");
    expect(generated).toContain("「关键转折」");
    expect(generated).toContain("不要分小点或列表");
    expect(reformat).toContain("【原文】旧标题");
    expect(reformat).toContain("旧正文");
    expect(reformat).toContain("不新增原文没有的事实");
    expect(reformat).toContain("| 尝试 | 做法 | 卡点 |");
    expect(reformat).toContain("不要分小点或列表");

    const note = `${renderExploreNote(
      { title: "旧标题", body: "旧正文\n\n## 尝试\n旧尝试" },
      "某个主题",
      AT,
    )}\n${EXPLORE_REVIEW_MARKER}\n\n## 学与问（探索闭环）\n\n### 第 1 轮 · 提问\n`;
    const next = replaceExploreEssayBody(note, "## 问题\n新问题\n\n## 尝试\n新尝试");
    expect(next).toContain(`${EXPLORE_PROPERTY}: true`);
    expect(next).toContain("# 旧标题");
    expect(next).toContain("> 探索主题：某个主题");
    expect(next).toContain("## 问题\n新问题\n\n## 尝试\n新尝试");
    expect(next).not.toContain("旧尝试");
    expect(next).toContain(EXPLORE_REVIEW_MARKER);
    expect(next).toContain("### 第 1 轮 · 提问");

    const noReview = replaceExploreEssayBody(
      renderExploreNote({ title: "标题", body: "旧正文" }, "", AT),
      "## 问题\n新正文",
    );
    expect(noReview).toContain("## 问题\n新正文");
    expect(noReview).not.toContain(EXPLORE_REVIEW_MARKER);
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

  it("出题 / 点评 / 讲解提示词注入掌握档案与严格判级规则", () => {
    const mastery: ExploreMastery = {
      level: 2,
      passed: 1,
      total: 3,
      blindspots: ["为什么有四季"],
      covered: ["昼夜交替"],
      updatedAt: AT,
    };
    const grill = buildGrillPrompt("潮汐", "月球引力。", mastery);
    expect(grill).toContain("待复测盲点：为什么有四季");
    expect(grill).toContain("已掌握要点：昼夜交替");
    expect(grill).toContain("优先复测待复测盲点");
    expect(grill).toContain("预测结果");
    expect(grill).toContain("找漏洞");
    expect(grill).toContain("迁移到新场景");
    expect(buildGrillPrompt("潮汐", "月球引力。", { ...mastery, blindspots: [] })).toContain(
      "提高难度",
    );

    const evaluate = buildGrillEvaluatePrompt(
      "潮汐",
      "月球引力。",
      [{ question: "为什么？", answer: "因为引力" }],
      mastery,
    );
    expect(evaluate).toContain("半对");
    expect(evaluate).toContain("更窄的追问");
    expect(evaluate).toContain("如果……还成立吗");
    expect(evaluate).toContain("待复测盲点：为什么有四季");
    expect(evaluate).toContain("【掌握度】通过=");

    const explain = buildExplainPrompt("潮汐", "月球引力。", mastery);
    expect(explain).toContain("不要再出题");
    expect(explain).toContain("待复测盲点：为什么有四季");
    expect(explain).toContain("常见误解");
    expect(explain).not.toContain("【作答】");
    // 没有掌握档案也能直接讲解
    const plain = buildExplainPrompt("潮汐", "月球引力。");
    expect(plain).toContain("【短篇】潮汐");
    expect(plain).not.toContain("读者掌握档案");
  });
});

describe("/explore 掌握档案与严格判级", () => {
  const qa = [
    { question: "为什么有四季？", answer: "地轴倾斜" },
    { question: "月球引力如何影响潮汐？", answer: "不太清楚" },
    { question: "为什么会有潮汐锁定？", answer: "潮汐摩擦" },
  ];

  it("解析逐题判词与【掌握度】机器行，点评正文不含机器行", () => {
    const raw = [
      "1. 通过：答出了地轴倾斜这个关键。追问：如果地轴不倾斜会怎样？",
      "2. 有遗漏：只说了引力，没讲清两侧隆起。追问：月球正对的那一面海水为什么也隆起？",
      "3. 未掌握：没有说明能量耗散。",
      "",
      "**总体建议**：先补潮汐隆起的成因。",
      "【掌握度】通过=1 总数=3 已掌握=地轴倾斜；潮汐锁定 待复测=海水两侧隆起；能量耗散",
    ].join("\n");
    const parsed = parseGrillEvaluation(raw, qa);
    expect(parsed.recognized).toBe(true);
    expect(parsed.passed).toBe(1);
    expect(parsed.total).toBe(3);
    expect(parsed.verdicts).toEqual(["pass", "partial", "fail"]);
    expect(parsed.covered).toEqual(["地轴倾斜", "潮汐锁定"]);
    expect(parsed.blindspots).toEqual(["海水两侧隆起", "能量耗散"]);
    expect(parsed.feedback).toContain("有遗漏");
    expect(parsed.feedback).toContain("总体建议");
    expect(parsed.feedback).not.toContain("【掌握度】");
  });

  it("没有机器行时按判词推断通过数，并把未通过题目当盲点", () => {
    const parsed = parseGrillEvaluation(
      "1. 通过：不错\n2. 未掌握：没答到点\n3. 有遗漏：漏了一半",
      qa,
    );
    expect(parsed.recognized).toBe(true);
    expect(parsed.passed).toBe(1);
    expect(parsed.total).toBe(3);
    expect(parsed.blindspots).toEqual(["月球引力如何影响潮汐？", "为什么会有潮汐锁定？"]);
    expect(parsed.covered).toEqual([]);

    // 模型完全跑偏：不认作有效判级
    const garbage = parseGrillEvaluation("请先配置 API Key", qa);
    expect(garbage.recognized).toBe(false);
    expect(garbage.feedback).toBe("请先配置 API Key");
  });

  it("错题变式题：提示词要求换角度不照搬，解析时抽出且不留在点评正文", () => {
    const prompt = buildGrillEvaluatePrompt("潮汐", "月球引力。", qa);
    expect(prompt).toContain("变式题：");
    expect(prompt).toContain("不照搬原题");
    expect(prompt).toContain("换角度");

    const raw = [
      "1. 通过：答出了地轴倾斜。",
      "2. 有遗漏：只说了引力，没讲清两侧隆起。",
      "变式题：如果月球质量翻倍，潮汐幅度会怎样变化？",
      "**变式题**：换个场景，为什么背对月球的海水也会隆起？",
      "3. 未掌握：没有说明能量耗散。",
      "【掌握度】通过=1 总数=3 已掌握=无 待复测=海水两侧隆起；能量耗散",
    ].join("\n");
    const parsed = parseGrillEvaluation(raw, qa);
    expect(parsed.variants).toEqual([
      "如果月球质量翻倍，潮汐幅度会怎样变化？",
      "换个场景，为什么背对月球的海水也会隆起？",
    ]);
    expect(parsed.verdicts).toEqual(["pass", "partial", "fail"]);
    expect(parsed.feedback).not.toContain("变式题");
    expect(parsed.feedback).toContain("有遗漏");
    expect(parsed.feedback).not.toContain("【掌握度】");
  });

  it("等级只在全对时升到 4，连续全对才升 5，空白不改变等级", () => {
    expect(deriveMasteryLevel(3, 3, 3, 0)).toBe(4);
    expect(deriveMasteryLevel(3, 3, 3, 4)).toBe(5);
    expect(deriveMasteryLevel(2, 3, 3, 4)).toBe(3);
    expect(deriveMasteryLevel(1, 3, 3, 2)).toBe(2);
    expect(deriveMasteryLevel(0, 3, 3, 2)).toBe(1);
    expect(deriveMasteryLevel(0, 3, 0, 2)).toBe(2);
    expect(masteryLevelLabel(5)).toContain("讲给别人");
    expect(masteryLevelLabel(99)).toBe(masteryLevelLabel(5));
  });

  it("合并掌握档案：盲点替换、已掌握累积去重、缺省时保留旧盲点", () => {
    const first = updateExploreMastery(
      undefined,
      {
        feedback: "",
        passed: 1,
        total: 3,
        verdicts: ["pass", "partial", "fail"],
        covered: ["地轴倾斜"],
        blindspots: ["海水两侧隆起"],
        recognized: true,
        variants: [],
      },
      ["地轴倾斜", "引力", "潮汐"],
      AT,
    );
    expect(first).toMatchObject({
      level: 2,
      passed: 1,
      total: 3,
      blindspots: ["海水两侧隆起"],
      covered: ["地轴倾斜"],
      updatedAt: AT,
    });
    expect(formatMasterySummary(first)).toContain("Lv.2/5");
    expect(formatMasterySummary(first)).toContain("待复测：海水两侧隆起");

    const second = updateExploreMastery(
      first,
      {
        feedback: "",
        passed: 2,
        total: 3,
        verdicts: [],
        covered: ["新要点", "地轴倾斜"],
        recognized: true,
        variants: [],
      },
      ["a", "b", "c"],
      AT + 1,
    );
    expect(second.level).toBe(3);
    expect(second.blindspots).toEqual(["海水两侧隆起"]);
    expect(second.covered).toEqual(["新要点", "地轴倾斜"]);

    const four = updateExploreMastery(
      undefined,
      {
        feedback: "",
        passed: 3,
        total: 3,
        verdicts: ["pass", "pass", "pass"],
        covered: [],
        blindspots: [],
        recognized: true,
        variants: [],
      },
      ["a", "b", "c"],
      AT,
    );
    expect(four.level).toBe(4);
    expect(four.blindspots).toEqual([]);
    const five = updateExploreMastery(
      four,
      {
        feedback: "",
        passed: 3,
        total: 3,
        verdicts: ["pass", "pass", "pass"],
        covered: [],
        recognized: true,
        variants: [],
      },
      ["a", "b", "c"],
      AT + 1,
    );
    expect(five.level).toBe(5);
    expect(five.blindspots).toEqual([]);
  });

  it("校验持久化的掌握档案：夹紧数值、清理要点、坏数据丢弃", () => {
    const normalized = normalizeExploreMastery({
      level: 9,
      passed: 5,
      total: 2,
      blindspots: [" a ", "a", "", "b", "c", "d", "e", "f", "g"],
      covered: Array.from({ length: 12 }, (_, index) => `点${index}`),
      updatedAt: 123,
    });
    expect(normalized?.level).toBe(5);
    expect(normalized?.total).toBe(2);
    expect(normalized?.passed).toBe(2);
    expect(normalized?.blindspots).toHaveLength(MAX_MASTERY_POINTS);
    expect(normalized?.blindspots.slice(0, 2)).toEqual(["a", "b"]);
    expect(normalized?.covered).toHaveLength(8);
    expect(normalized?.updatedAt).toBe(123);

    expect(normalizeExploreMastery({ level: "x" })).toBeUndefined();
    expect(normalizeExploreMastery(null)).toBeUndefined();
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

  it("讲解轮次单独成节，不渲染空的问答列表", () => {
    const review = renderExploreReview([round("explain", [], "把概念讲清楚。")]);
    expect(review).toContain("### 第 1 轮 · 讲解");
    expect(review).toContain("**AI 讲解**");
    expect(review).toContain("把概念讲清楚。");
    expect(review).not.toContain("- 问：");
    expect(review).not.toContain("**我的作答**");
    expect(review).not.toContain("\n\n\n");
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

  it("保留 explain 轮次与掌握档案，克隆后互不共享数组", () => {
    const meta = normalizeExploreMeta({
      path: "AWiki/drafts/a.md",
      title: "潮汐",
      rounds: [
        { kind: "explain", at: 5, questions: [], answers: [], ai: "讲解正文" },
        { kind: "unknown", at: 6, questions: ["x"], answers: [], ai: "" },
      ],
      mastery: {
        level: 3,
        passed: 2,
        total: 3,
        blindspots: ["盲点一"],
        covered: ["要点一"],
        updatedAt: AT,
      },
    });
    expect(meta?.rounds).toHaveLength(1);
    expect(meta?.rounds[0].kind).toBe("explain");
    expect(meta?.mastery?.level).toBe(3);
    expect(meta?.mastery?.blindspots).toEqual(["盲点一"]);

    const clone = cloneExploreMeta(meta!);
    clone.mastery?.blindspots.push("盲点二");
    clone.mastery?.covered.push("要点二");
    expect(meta?.mastery?.blindspots).toEqual(["盲点一"]);
    expect(meta?.mastery?.covered).toEqual(["要点一"]);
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
        mastery: {
          level: 2,
          passed: 1,
          total: 3,
          blindspots: ["盲点"],
          covered: ["要点"],
          updatedAt: AT,
        },
      },
    });

    const restored = SessionStore.fromSnapshot(JSON.parse(JSON.stringify(store.toSnapshot())));
    const message = restored.active()?.messages[1];
    expect(message?.kind).toBe("explore");
    expect(message?.explore?.title).toBe("潮汐");
    expect(message?.explore?.rounds[0].questions).toEqual(["为什么？"]);
    expect(message?.explore?.mastery?.level).toBe(2);
    expect(message?.explore?.mastery?.blindspots).toEqual(["盲点"]);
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
