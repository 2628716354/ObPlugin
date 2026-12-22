/**
 * /explore 命令实现（从 ui/llm-chat-view.ts 拆出）。
 * 宿主能力通过 LlmChatView 显式传入，命令自己负责提示词、执行与结果渲染。
 */
import { Menu } from "../../../core/ui/menu";
import {
  errorMessage,
  isTaskCancelled,
} from "../ui/chat-utils";
import { splitFrontmatter } from "../../../core/frontmatter";
import type { ChatSession } from "../llm/sessions";
import type { ChatMessage, ExploreMeta } from "../llm/types";
import {
  appendExploreReviewRounds,
  buildAskPrompt,
  buildExplainPrompt,
  buildExplorePrompt,
  buildExploreReformatPrompt,
  buildGrillEvaluatePrompt,
  buildGrillPrompt,
  exploreDraftFileName,
  formatMasterySummary,
  MAX_EXPLORE_QUESTIONS,
  parseExploreEssay,
  parseGrillEvaluation,
  parseQuestions,
  renderExploreChatEntry,
  renderExploreNote,
  replaceExploreEssayBody,
  stripExploreReview,
  updateExploreMastery,
  type ExploreQA,
} from "../logic/explore";
import {
  joinVaultPath,
  wikiDir,
} from "../logic/paths";
import {
  QuestionsModal,
} from "../ui/modals";
import { runWikiTask } from "./task";

import type { LlmChatView } from "../ui/llm-chat-view";

import { Notice } from "../../../core/ui/notice";
/** 文档内入口触发的提问 / 拷打：答完立即把这一轮写回短篇，避免再次找不到原会话 */
export interface ExploreRunOptions {
  commit?: boolean;
}

export function runExplore(host: LlmChatView, session: ChatSession, arg: string): Promise<void> {
  return runWikiTask(host, {
    session,
    busyNotice: "正在处理其他任务，可点击停止按钮中断",
    blockOnStreaming: true,
    header: { content: "正在构思短篇…", kind: "explore" },
    run: async (ctx) => {
      const progress = ctx.message;
      if (!progress) return;

      const topic = arg.trim();

      await host.wiki.ensure();
      const avoidTitles = await host.wiki.listDraftTitles();
      // 随机探索要从已有 Wiki 内容出发：只读 metadataCache，不逐篇读文件
      const wikiTopics = topic ? [] : await host.wiki.listPageTopics();
      host.setPending(
        !topic && wikiTopics.length === 0
          ? "正在创作短篇（Wiki 还没有页面，本次自由选题）"
          : "正在创作短篇",
      );
      const raw = await host.requestText(
        buildExplorePrompt({ topic, avoidTitles, at: Date.now(), wikiTopics }),
        host.currentBackendId(),
        (status) => host.setPending(status),
        undefined,
        // 生成过程通常几十秒，显示已收到的字数，避免界面看起来像卡死
        (chars) => host.updatePendingText(`正在创作短篇 · 已收到 ${chars} 字`),
      );
      host.assertActive();
      if (!raw.trim()) throw new Error("模型没有返回短篇内容");

      const essay = parseExploreEssay(raw, topic);
      const at = Date.now();
      const base = wikiDir(host.wiki.root(), "drafts");
      let path = joinVaultPath(base, exploreDraftFileName(essay.title, at));
      let suffix = 1;
      while (await host.wiki.draftExists(path)) {
        path = joinVaultPath(
          base,
          exploreDraftFileName(`${essay.title}-${suffix}`, at + suffix * 1000),
        );
        suffix += 1;
      }
      await host.wiki.writeDraft(
        path,
        renderExploreNote(
          essay,
          topic || (wikiTopics.length > 0 ? "随机探索（从已有 Wiki 延伸）" : ""),
          at,
        ),
      );
      await host.wiki.appendLog("explore", `${essay.title} → ${path}`);

      progress.explore = { path, title: essay.title, rounds: [], written: 0 };
      // 正文已在主窗口打开，对话里只留右键追问的入口，别把全文塞进会话上下文
      progress.content = renderExploreChatEntry(progress.explore);
      new Notice(`短篇已写入 ${path}`, 5000);
      await host.openWikiLink(path);
    },
    cancelled: () => "已停止生成短篇，未写入 drafts。",
    failed: (_ctx, error) => {
      const text = `生成短篇失败：${errorMessage(error)}`;
      return { content: text, notice: text };
    },
  });
}

  /** 探索消息的右键菜单：ask / grill me / 写回短篇 / 打开短篇 */
export function showExploreMenu(host: LlmChatView, event: MouseEvent, message: ChatMessage): void {
    const meta = message.explore;
    if (!meta) return;
    if (host.streaming || host.ingesting) {
      new Notice("请等待当前任务完成", 2000);
      return;
    }
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle(`ask · 提出疑问（≤${MAX_EXPLORE_QUESTIONS}）`)
        .setIcon("help-circle")
        .onClick(() => void exploreAsk(host, message)),
    );
    const pendingGrill = meta.pendingGrill?.questions.length ?? 0;
    menu.addItem((item) =>
      item
        .setTitle(
          pendingGrill > 0
            ? `grill me · 继续作答（${pendingGrill} 题）`
            : `grill me · 拷打我（≤${MAX_EXPLORE_QUESTIONS}）`,
        )
        .setIcon("swords")
        .onClick(() => void exploreGrill(host, message)),
    );
    menu.addItem((item) =>
      item
        .setTitle("explain · 直接讲解")
        .setIcon("lightbulb")
        .onClick(() => void exploreExplain(host, message)),
    );
    menu.addItem((item) =>
      item
        .setTitle("写回短篇")
        .setIcon("save")
        .onClick(() => void exploreCommit(host, message)),
    );
    menu.addItem((item) =>
      item
        .setTitle("打开短篇")
        .setIcon("book-open")
        .onClick(() => void host.openWikiLink(meta.path)),
    );
    menu.showAtMouseEvent(event);
  }

  /**
 * 文档右键「调整格式」：按最新探索短篇格式整理当前短篇正文。
 * 与 `/explore` 生成共用 `exploreFormatRequirements()`，只替换正文，
 * 保留 frontmatter、一级标题、主题行与文末复盘段。
 */
export async function reformatExploreDoc(host: LlmChatView, path: string): Promise<void> {
  if (host.streaming || host.ingesting) {
    new Notice("请等待当前任务完成", 2500);
    return;
  }
  let raw: string | null;
  try {
    raw = await host.wiki.readDraft(path);
  } catch (error) {
    new Notice(`读取短篇失败：${errorMessage(error)}`, 8000);
    return;
  }
  if (raw === null) {
    new Notice("短篇文件已不存在，无法调整格式", 5000);
    return;
  }
  const { body: withoutFrontmatter } = splitFrontmatter(stripExploreReview(raw));
  const existing = parseExploreEssay(withoutFrontmatter, "探索短篇");
  if (!existing.body.trim()) {
    new Notice("短篇正文为空，无法调整格式", 5000);
    return;
  }
  const prompt = buildExploreReformatPrompt(existing.title, existing.body);
  host.beginTask();
  try {
    host.setPending("正在按最新格式调整短篇…");
    const output = await host.requestText(
      prompt,
      host.currentBackendId(),
      (status) => host.setPending(status),
      undefined,
      (chars) => host.setPending(`正在调整格式 · 已收到 ${chars} 字`),
    );
    host.assertActive();
    const formatted = parseExploreEssay(output, existing.title);
    if (!formatted.body.trim()) throw new Error("模型没有返回整理后的正文");
    const next = replaceExploreEssayBody(raw, formatted.body);
    await host.wiki.writeDraft(path, next);
    await host.wiki.appendLog("explore", `调整格式：${existing.title} → ${path}`);
    new Notice(`已按最新格式调整 ${path}`, 5000);
  } catch (error) {
    if (isTaskCancelled(error)) new Notice("已停止调整格式，短篇未修改", 4000);
    else new Notice(`调整格式失败：${errorMessage(error)}`, 8000);
  } finally {
    host.clearPending();
    host.endTask();
  }
}

/** 读短篇正文；复盘段落不喂给模型，避免越问越啰嗦 */
export async function readExploreBody(host: LlmChatView, path: string): Promise<string | null> {
    try {
      const raw = await host.wiki.readDraft(path);
      if (raw === null) {
        new Notice("短篇文件已不存在，无法继续", 5000);
        return null;
      }
      return stripExploreReview(raw);
    } catch (error) {
      new Notice(`读取短篇失败：${errorMessage(error)}`, 8000);
      return null;
    }
  }

export async function exploreAsk(
  host: LlmChatView,
  message: ChatMessage,
  options: ExploreRunOptions = {},
): Promise<void> {
    const session = host.store.active();
    const meta = message.explore;
    if (!session || !meta) return;
    if ((await readExploreBody(host, meta.path)) === null) return;

    new QuestionsModal(
      host.app,
      {
        heading: "ask · 提出你的疑问",
        hint: `看完短篇后，把没懂的地方写下来（最多 ${MAX_EXPLORE_QUESTIONS} 个，一行一个）。AI 会逐一解答。`,
        fields: [
          {
            label: "你的疑问",
            placeholder: "例如：为什么会发生这个现象？它和……有什么区别？",
          },
        ],
        submitLabel: "提交疑问",
      },
      (values) => {
        const questions = parseQuestions(values[0] ?? "");
        if (questions.length === 0) {
          new Notice("请至少输入一个问题");
          return;
        }
        void runExploreAsk(host, session, message, questions, options);
      },
    ).open();
  }

export async function runExploreAsk(
    host: LlmChatView,
    session: ChatSession,
    message: ChatMessage,
    questions: string[],
    options: ExploreRunOptions = {},
  ): Promise<void> {
    const meta = message.explore;
    if (!meta || !host.store.get(session.id) || host.streaming || host.ingesting) return;
    const body = await readExploreBody(host, meta.path);
    if (body === null) return;
    if (host.streaming || host.ingesting) return;

    host.beginTask();
    try {
      host.store.append(session.id, {
        role: "user",
        content: `关于《${meta.title}》的疑问：\n${questions
          .map((question, index) => `${index + 1}. ${question}`)
          .join("\n")}`,
      });
      const answer = await host.runScoped(session, buildAskPrompt(meta.title, body, questions));
      message.explore?.rounds.push({
        kind: "ask",
        at: Date.now(),
        questions,
        answers: [],
        ai: answer,
      });
      void host.saveSessions();
    } finally {
      host.endTask();
      host.renderMessages();
    }
    if (options.commit) await autoWriteExploreRounds(host, message, "提问");
  }

/** 打开 grill 作答弹窗；pending 里的题与草稿可反复恢复，提交或换题才改写 */
function openGrillModal(
  host: LlmChatView,
  session: ChatSession,
  message: ChatMessage,
  questions: string[],
  options: ExploreRunOptions,
  resumed: boolean,
): void {
  const meta = message.explore;
  if (!meta) return;
  const initialValues = resumed ? (meta.pendingGrill?.answers ?? []) : [];
  new QuestionsModal(
    host.app,
    {
      heading: "grill me · 请作答",
      hint: resumed
        ? `上次生成的 ${questions.length} 道题还没提交；先作答，想换一组点刷新图标。`
        : "先自己想清楚再写，AI 会逐题判断你是否真的理解。最多写 3 题的答案。",
      fields: questions.map((question) => ({
        label: question,
        placeholder: "写下你的理解…",
      })),
      submitLabel: "提交作答",
      initialValues,
      onDismiss: (values) => {
        const current = message.explore;
        if (!current?.pendingGrill) return;
        current.pendingGrill.answers = values.slice(0, MAX_EXPLORE_QUESTIONS);
        void host.saveSessions();
        new Notice("已保留这组题目与作答草稿，再点「拷打」可继续作答", 5000);
      },
      extraAction: {
        text: "换一组题",
        icon: "refresh-cw",
        onClick: () => {
          // 旧题先留着：新题生成成功才覆盖；失败或取消时还能回到旧题
          window.setTimeout(() => void startGrillGeneration(host, session, message, options), 0);
        },
      },
    },
    (values) => {
      const current = message.explore;
      if (current?.pendingGrill) {
        current.pendingGrill.answers = values.slice(0, MAX_EXPLORE_QUESTIONS);
        void host.saveSessions();
      }
      void runExploreGrillEvaluate(host, session, message, questions, values, options);
    },
  ).open();
}

/** 真正向模型要一组新题，成功后写入 pendingGrill 并打开作答弹窗 */
async function startGrillGeneration(
  host: LlmChatView,
  session: ChatSession,
  message: ChatMessage,
  options: ExploreRunOptions,
): Promise<void> {
  const meta = message.explore;
  if (!meta || !host.store.get(session.id) || host.streaming || host.ingesting) return;
  const body = await readExploreBody(host, meta.path);
  if (body === null) return;
  if (host.streaming || host.ingesting) return;

  host.beginTask();
  let questions: string[] = [];
  try {
    host.store.append(session.id, {
      role: "user",
      content: `grill me：请根据《${meta.title}》拷打我，不超过 ${MAX_EXPLORE_QUESTIONS} 题。`,
    });
    const raw = await host.runScoped(
      session,
      buildGrillPrompt(meta.title, body, message.explore?.mastery),
    );
    questions = parseQuestions(raw);
  } finally {
    host.endTask();
    host.renderMessages();
  }
  if (questions.length === 0) {
    new Notice("AI 这次没有给出有效题目，请再试一次", 5000);
    return;
  }
  if (!message.explore) return;
  message.explore.pendingGrill = { at: Date.now(), questions, answers: [] };
  void host.saveSessions();
  openGrillModal(host, session, message, questions, options, false);
}

export async function exploreGrill(
  host: LlmChatView,
  message: ChatMessage,
  options: ExploreRunOptions = {},
): Promise<void> {
  const session = host.store.active();
  const meta = message.explore;
  if (!session || !meta || host.streaming || host.ingesting) return;
  const pending = meta.pendingGrill;
  if (pending && pending.questions.length > 0) {
    openGrillModal(host, session, message, pending.questions, options, true);
    return;
  }
  await startGrillGeneration(host, session, message, options);
}

export async function runExploreGrillEvaluate(
    host: LlmChatView,
    session: ChatSession,
    message: ChatMessage,
    questions: string[],
    values: string[],
    options: ExploreRunOptions = {},
  ): Promise<void> {
    const meta = message.explore;
    if (!meta || !host.store.get(session.id) || host.streaming || host.ingesting) return;
    const body = await readExploreBody(host, meta.path);
    if (body === null) return;
    if (host.streaming || host.ingesting) return;

    const answers = questions.map((_, index) => (values[index] ?? "").trim());
    const qa: ExploreQA[] = questions.map((question, index) => ({
      question,
      answer: answers[index],
    }));
    host.beginTask();
    try {
      host.store.append(session.id, {
        role: "user",
        content: `我的作答：\n${qa
          .map(
            (item, index) =>
              `${index + 1}. ${item.question}\n   答：${item.answer || "（未作答）"}`,
          )
          .join("\n")}`,
      });
      const rawFeedback = await host.runScoped(
        session,
        buildGrillEvaluatePrompt(meta.title, body, qa, message.explore?.mastery),
      );
      if (message.explore) {
        const at = Date.now();
        const evaluation = parseGrillEvaluation(rawFeedback, qa);
        // 判级信号不可用（模型跑偏 / 返回配置提示）时不动掌握档案
        const nextMastery = evaluation.recognized
          ? updateExploreMastery(message.explore.mastery, evaluation, answers, at)
          : message.explore.mastery;
        let display = evaluation.recognized ? evaluation.feedback : rawFeedback.trim();
        const variants = evaluation.recognized ? evaluation.variants : [];
        if (variants.length > 0) {
          const variantBlock = [
            "**错题变式（换角度再考一遍）**",
            ...variants.map((question, index) => `${index + 1}. ${question}`),
          ].join("\n");
          display = display ? `${display}\n\n${variantBlock}` : variantBlock;
        }
        if (nextMastery) {
          const summary = formatMasterySummary(nextMastery);
          display = display ? `${display}\n\n${summary}` : summary;
        }
        // 把流式落到会话里的原始点评换成去掉机器行、带掌握度摘要的版本
        const assistant = [...session.messages]
          .reverse()
          .find((item) => item.role === "assistant");
        if (assistant) assistant.content = display;
        if (nextMastery) message.explore.mastery = nextMastery;
        message.explore.rounds.push({
          kind: "grill",
          at,
          questions,
          answers,
          ai: display,
        });
        // 提交并拿到点评后才清掉待答题组；有错题变式时留作下一轮重练（中途失败还可重试）
        message.explore.pendingGrill =
          variants.length > 0 ? { at, questions: variants, answers: [] } : undefined;
      }
      void host.saveSessions();
    } finally {
      host.endTask();
      host.renderMessages();
    }
    if (options.commit) await autoWriteExploreRounds(host, message, "拷打");
  }

/**
 * explain · 逃生口：不再出题考，直接把掌握档案里的盲点讲透。
 * 讲解同样作为一轮写回短篇复盘段（`kind: "explain"`）。
 */
export async function exploreExplain(
  host: LlmChatView,
  message: ChatMessage,
  options: ExploreRunOptions = {},
): Promise<void> {
  const session = host.store.active();
  const meta = message.explore;
  if (!session || !meta || host.streaming || host.ingesting) return;
  const body = await readExploreBody(host, meta.path);
  if (body === null) return;
  if (host.streaming || host.ingesting) return;

  const focus = meta.mastery?.blindspots.length
    ? `（重点讲清：${meta.mastery.blindspots.join("；")}）`
    : "";
  host.beginTask();
  try {
    host.store.append(session.id, {
      role: "user",
      content: `explain：请直接讲解《${meta.title}》${focus}`,
    });
    const answer = await host.runScoped(
      session,
      buildExplainPrompt(meta.title, body, message.explore?.mastery),
    );
    if (message.explore) {
      message.explore.rounds.push({
        kind: "explain",
        at: Date.now(),
        questions: [],
        answers: [],
        ai: answer,
      });
    }
    void host.saveSessions();
  } finally {
    host.endTask();
    host.renderMessages();
  }
  if (options.commit) await autoWriteExploreRounds(host, message, "讲解");
}

/** 把尚未写回的轮次追加到短篇末尾（保留已有复盘段）；返回本次写回轮次数 */
export async function writePendingExploreRounds(
  host: LlmChatView,
  meta: ExploreMeta,
): Promise<number> {
  const pending = meta.rounds.length - meta.written;
  if (pending <= 0) return 0;
  const raw = await host.wiki.readDraft(meta.path);
  if (raw === null) throw new Error("短篇文件已不存在");
  await host.wiki.writeDraft(
    meta.path,
    appendExploreReviewRounds(raw, meta.rounds.slice(meta.written)),
  );
  meta.written = meta.rounds.length;
  void host.saveSessions();
  host.renderMessages();
  await host.wiki.appendLog("explore", `复盘写回：${meta.title}（${pending} 轮问答）`);
  return pending;
}

/** 文档内入口触发的自动写回：失败只提示，不影响已经生成的回答 */
async function autoWriteExploreRounds(
  host: LlmChatView,
  message: ChatMessage,
  label: string,
): Promise<void> {
  const meta = message.explore;
  if (!meta) return;
  try {
    const written = await writePendingExploreRounds(host, meta);
    if (written > 0) {
      new Notice(`已将 ${written} 轮${label}写回 ${meta.path}`, 5000);
    }
  } catch (error) {
    new Notice(`写回短篇失败：${errorMessage(error)}`, 8000);
  }
}

/** 把尚未写回的问答追加到短篇末尾；重复调用幂等 */
export async function exploreCommit(host: LlmChatView, message: ChatMessage): Promise<void> {
  const meta = message.explore;
  if (!meta) return;
  const pending = meta.rounds.length - meta.written;
  if (pending <= 0) {
    new Notice("还没有新的问答可以写回短篇");
    return;
  }
  try {
    const written = await writePendingExploreRounds(host, meta);
    new Notice(`已将 ${written} 轮问答写回 ${meta.path}`, 5000);
  } catch (error) {
    new Notice(`写回失败：${errorMessage(error)}`, 8000);
  }
}

  /** /lint：本地检查 + AI 全局结构整理（删除页面前二次确认，前后记录快照，可中途停止） */
