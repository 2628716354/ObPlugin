/**
 * 「AnyToMd」功能：把 Word / PPT / Excel / ODF / RTF / EPUB / CSV / PDF 转成 Markdown。
 *
 * 交互只有一处入口：在文件列表里右键受支持的文件 → 「AnyToMd：转换为 Markdown」，
 * 结果写到同目录同名 .md（不覆盖已有文件）。
 *
 * 流程（勾选的转换器按顺序尝试）：
 * 1. 本地结构校验判好坏（代码围栏 / 标题层级 / 页码残留 / 硬换行），脏稿不打分直接换下一个；
 * 2. 结构干净才让 AI 复核语义打分，达标即用；
 * 3. 全都不干净时，**先把问题最少的那份原文落盘**，再让 AI 在它基础上分段修复并原地覆盖。
 *    先落盘是刻意的：AI 失败也不丢结果，用户也不用在 `(1)(2)` 里猜哪份是修过的。
 *
 * 过程中的阶段、段号、模型名、耗时都显示在同一条常驻 Notice 里，每次模型请求还会
 * 追加到 `%TEMP%\obplugin-anytomd.log`（只记元信息，不记正文）。
 *
 * 仅桌面端生效（转换器要么靠 Node 的 require 加载，要么要起子进程），移动端不注册菜单。
 */
import { Notice, TFile } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { openPluginSettings } from "../../core/host/plugin-settings";
import { getNodeRequire } from "../../core/node";
import { errorMessage } from "../../core/errors";
import { resolveApiBackend } from "../wiki/llm/backend";
import { completeText } from "../wiki/llm/complete";
import {
  MAX_REWRITE_TOTAL,
  buildRewritePrompt,
  buildScorePrompt,
  parseScore,
  rewriteWithinBudget,
  splitForRewrite,
  unwrapFence,
  type MarkdownScore,
} from "./ai";
import {
  conversionErrorText,
  convertToMarkdown,
  overwriteConversionMarkdown,
  writeConversionMarkdown,
  type WrittenMarkdown,
} from "./convert";
import { converterById, selectedConverters, supportsPath } from "./converters";
import { conversionLogPath, logConversion } from "./diagnose";
import { formatLocally } from "./local-format";
import { runPipeline, type PipelineConverter } from "./pipeline";
import { inspectMarkdown, issueLines, issueSummary, type QualityIssue } from "./quality";
import { converterStatus } from "./runtime";
import { anyToMdSettingsCard } from "./settings-card";

/** 右键菜单项标题（同时也是去重用的贡献点 id，见 core/host/menu.ts） */
const MENU_ID = "any-to-md";
const MENU_TITLE = "AnyToMd：转换为 Markdown";

/** 进度回调：更新常驻 Notice 的阶段文案（耗时由外层统一追加） */
type Stage = (text: string) => void;

/** 当前配置实际会请求的模型名（只用于进度 / 日志展示） */
function modelLabel(plugin: FeatureHost): string {
  const backend = resolveApiBackend(plugin.settings.llm, plugin.settings.llm.preset);
  return backend.api.model.trim() || "未配置模型";
}

/** 让模型给一份转换结果打分；打分不可用（没配 Key / 请求失败 / 解析不出）返回 null */
async function scoreMarkdown(
  plugin: FeatureHost,
  file: TFile,
  input: { converterId: string; markdown: string },
  model: string,
  stage: Stage,
): Promise<MarkdownScore | null> {
  const ask = async (retry: boolean) =>
    completeText(
      plugin.settings.llm,
      buildScorePrompt({
        fileName: file.name,
        converterName: converterById(input.converterId).name,
        markdown: input.markdown,
        retry,
      }),
      // 推理类模型会先花 token 思考，256 太小会把 JSON 截没；解析失败再要一次纯格式回复
      { temperature: 0, maxTokens: 1024, timeoutMs: 90_000 },
    );

  stage(`AI 复核结构（${model}）…`);
  const started = Date.now();
  const first = await ask(false);
  logConversion("score", {
    file: file.name,
    converterId: input.converterId,
    ok: first.ok,
    chars: first.text.length,
    ms: Date.now() - started,
    message: first.message,
  });
  if (!first.ok) {
    new Notice(`AnyToMd：AI 打分不可用（${first.message}），直接使用该转换结果`, 8000);
    return null;
  }
  const score = parseScore(first.text);
  if (score) return score;

  stage(`AI 打分回复解析失败，再要一次（${model}）…`);
  const second = await ask(true);
  const retried = second.ok ? parseScore(second.text) : null;
  logConversion("score-retry", {
    file: file.name,
    converterId: input.converterId,
    ok: Boolean(retried),
    chars: second.text.length,
    message: second.message,
  });
  if (retried) return retried;

  new Notice("AnyToMd：AI 打分结果无法解析，直接使用该转换结果", 6000);
  return null;
}

/** 修复结果：修好的正文（拼接后）+ 仍然残留的结构问题数 */
interface RewriteResult {
  markdown: string;
  leftover: number;
}

/**
 * 让模型修复得分最高的半成品：长文分段修，单段失败只影响那一段；拿不到任何可用结果返回 null。
 * 分段而不是整篇回写，是因为整篇的长文会撞模型输出上限、后半截直接丢。
 */
async function rewriteMarkdown(
  plugin: FeatureHost,
  file: TFile,
  input: { converterId: string; markdown: string; score?: number; reason: string },
  model: string,
  stage: Stage,
): Promise<RewriteResult | null> {
  if (!rewriteWithinBudget(input.markdown)) {
    new Notice(
      `AnyToMd：转换结果超过 ${MAX_REWRITE_TOTAL} 字，不再交给 AI 修复（避免截断丢内容）`,
      8000,
    );
    return null;
  }

  const chunks = splitForRewrite(input.markdown);
  logConversion("rewrite-start", {
    file: file.name,
    converterId: input.converterId,
    chars: input.markdown.length,
    chunks: chunks.length,
    reason: input.reason,
  });

  /** 模型回复的样子（诊断「原样返回 / 空回复」时直接给用户看） */
  let replyPreview = "";

  /** 让模型修一段；失败返回空文本（提示由调用方决定） */
  const repair = async (
    markdown: string,
    part: number,
    previousIssues?: string[],
  ): Promise<{ text: string; message?: string }> => {
    const started = Date.now();
    const result = await completeText(
      plugin.settings.llm,
      buildRewritePrompt({
        fileName: file.name,
        converterName: converterById(input.converterId).name,
        markdown,
        score: input.score,
        reason: input.reason,
        part: chunks.length > 1 ? part : undefined,
        total: chunks.length > 1 ? chunks.length : undefined,
        previousIssues,
      }),
      { temperature: 0.2, maxTokens: 8192 },
    );
    const text = result.ok ? unwrapFence(result.text) : "";
    if (!replyPreview) {
      replyPreview = text
        ? text.replace(/\s+/g, " ").slice(0, 60)
        : result.ok
          ? "（空回复）"
          : `（请求失败：${result.message ?? "未知错误"}）`;
    }
    logConversion("rewrite-chunk", {
      file: file.name,
      part,
      chunks: chunks.length,
      retry: Boolean(previousIssues),
      ok: Boolean(text),
      inChars: markdown.length,
      outChars: text.length,
      ms: Date.now() - started,
      message: result.message,
    });
    if (!text) return { text: "", message: result.message };
    return { text };
  };

  /** 单段：修复 → 本地校验 → 带问题重试一次 */
  const repairOne = async (index: number): Promise<ChunkOutcome> => {
    const part = index + 1;
    const first = await repair(chunks[index], part);
    let text = first.text;
    let issues = text ? inspectMarkdown(text) : [];

    // 本地结构校验没通过（代码还拍平 / 页码还在 / 段落还是碎的）：带着问题清单重试一次
    if (text && issues.length > 0) {
      stage(`AI 重试 ${part}/${chunks.length} · ${model}`);
      const second = await repair(chunks[index], part, issueLines(issues));
      const secondIssues = second.text ? inspectMarkdown(second.text) : [];
      if (second.text && secondIssues.length < issues.length) {
        text = second.text;
        issues = secondIssues;
      }
    }

    return {
      text,
      ok: Boolean(text),
      issues,
      changed: Boolean(text) && squash(text) !== squash(chunks[index]),
    };
  };

  // 各段互不依赖，并行发请求：原来 3 段串行要 100 秒，并行后基本只等最慢的一段
  const outcomes: ChunkOutcome[] = new Array(chunks.length);
  let cursor = 0;
  let finished = 0;
  stage(`AI 修复 0/${chunks.length} · ${model}`);
  const worker = async (): Promise<void> => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= chunks.length) return;
      outcomes[index] = await repairOne(index);
      finished += 1;
      stage(`AI 修复 ${finished}/${chunks.length} · ${model}`);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(REWRITE_CONCURRENCY, chunks.length) }, () => worker()),
  );

  const fixed = outcomes.map((outcome, index) => (outcome.ok ? outcome.text : chunks[index]));
  const repaired = outcomes.filter((outcome) => outcome.ok).length;
  const changed = outcomes.filter((outcome) => outcome.changed).length;
  const leftover =
    outcomes.reduce((sum, outcome) => sum + outcome.issues.length + (outcome.ok ? 0 : 1), 0);

  logConversion("rewrite-done", {
    file: file.name,
    chunks: chunks.length,
    repaired,
    changed,
    leftover,
  });

  if (repaired === 0) {
    const logPath = conversionLogPath();
    new Notice(
      `AnyToMd：AI 修复全部失败，保留原始转换结果${logPath ? `（详情见 ${logPath}）` : ""}`,
      12000,
    );
    return null;
  }
  // 模型把原文一字不改地吐回来：把回复开头摆出来，别让用户对着同一份文件猜
  if (changed === 0) {
    new Notice(
      `AnyToMd：${model} 没有改动任何内容（回复开头：${replyPreview || "（空回复）"}），已保留本地整理结果，建议换更强的模型`,
      15000,
    );
    return null;
  }
  return { markdown: fixed.join("\n\n"), leftover };
}

/** 单段修复结果 */
interface ChunkOutcome {
  text: string;
  ok: boolean;
  issues: QualityIssue[];
  /** 和原文相比是否真的有改动 */
  changed: boolean;
}

/** 比较"有没有改动"时忽略空白差异（只合并段落不加字的情况也算改过） */
function squash(text: string): string {
  return text.replace(/\s+/g, "");
}

/** 同时在跑的修复段数：再大容易撞服务商并发限制 */
const REWRITE_CONCURRENCY = 3;

/** 右键菜单点击：按勾选顺序逐个转换 → 本地校验 / AI 打分择优 → 原文落盘 → 必要时原地修复 */
async function convertFromMenu(plugin: FeatureHost, file: TFile): Promise<void> {
  const settings = plugin.settings.anyToMd;

  // 勾选的转换器里，能转这个格式且已安装的才进流水线（未安装 / 平台不支持只提示，不中断）
  const usable: PipelineConverter[] = [];
  for (const converter of selectedConverters(settings?.converters)) {
    if (!supportsPath(converter, file.path)) continue;
    const status = converterStatus(plugin.app, plugin.manifest, converter.id);
    if (status.state === "installed") {
      usable.push({ id: converter.id, name: converter.name });
      continue;
    }
    new Notice(
      status.state === "unsupported"
        ? `${converter.name}：${status.detail}`
        : `${converter.name} 尚未安装，已跳过（可在设置里下载）`,
      6000,
    );
  }

  if (usable.length === 0) {
    new Notice(`AnyToMd：没有可用的转换器能转换 ${file.name}，请先在设置里下载`, 6000);
    openPluginSettings(plugin);
    return;
  }

  const ai = settings?.ai ?? { enabled: true, threshold: 7 };
  const model = modelLabel(plugin);
  const progress = startProgress(plugin, file);
  const stage = progress.stage;
  const started = Date.now();

  // 用对象装可变状态：回调里赋值后，TypeScript 不会把它收窄成 null
  const state: {
    raw: WrittenMarkdown | null;
    repair: RewriteResult | null;
    repairAttempted: boolean;
    localFormatted: boolean;
  } = { raw: null, repair: null, repairAttempted: false, localFormatted: false };

  logConversion("convert-start", { file: file.name, ai: ai.enabled, model });

  try {
    const outcome = await runPipeline(
      { converters: usable, aiEnabled: ai.enabled, threshold: ai.threshold },
      {
        convert: (id) => convertToMarkdown(plugin, file, converterById(id)),
        // 本地确定性整理：不花 token，模型不动时也能出结构像样的稿子
        format: (markdown) => {
          const result = formatLocally(markdown);
          logConversion("local-format", {
            file: file.name,
            changes: result.changes,
            inChars: markdown.length,
            outChars: result.markdown.length,
          });
          if (result.changes > 0) state.localFormatted = true;
          return result.markdown;
        },
        score: (input) => scoreMarkdown(plugin, file, input, model, stage),
        rewrite: async (input) => {
          state.repairAttempted = true;
          state.repair = await rewriteMarkdown(plugin, file, input, model, stage);
          return state.repair ? state.repair.markdown : null;
        },
        onProgress: stage,
        // 原文先落盘：AI 修复是"在已落盘的 md 上再改一遍"，失败也有可用的原始结果
        onRawReady: async (markdown, converterId) => {
          state.raw = await writeConversionMarkdown(plugin, file, markdown);
          logConversion("raw-written", {
            file: file.name,
            converterId,
            chars: markdown.length,
            target: state.raw.path,
          });
          stage(`原文已落盘 · ${converterById(converterId).name}`);
        },
      },
    );

    if (outcome.status === "failed") {
      logConversion("convert-failed", { file: file.name, message: outcome.message });
      const logPath = conversionLogPath();
      new Notice(
        `AnyToMd 转换失败：${conversionErrorText(outcome.message)}${logPath ? `（详情见 ${logPath}）` : ""}`,
        12000,
      );
      return;
    }

    const source = converterById(outcome.converterId).name;
    const raw = state.raw;
    let target: WrittenMarkdown | null = raw;
    if (outcome.rewritten && raw) {
      // 修复成功：原地覆盖刚写出的那一份，用户不用在多份 (1)(2) 里挑
      stage("写入 AI 修复结果");
      await overwriteConversionMarkdown(plugin, raw, file.name, outcome.markdown);
    } else if (!raw) {
      target = await writeConversionMarkdown(plugin, file, outcome.markdown);
    }

    logConversion("convert-done", {
      file: file.name,
      converterId: outcome.converterId,
      rewritten: outcome.rewritten,
      chars: outcome.markdown.length,
      target: target?.path,
      leftover: state.repair?.leftover,
      ms: Date.now() - started,
    });

    if (!target) {
      new Notice("AnyToMd：结果已丢失（未取到写入目标），请重试", 8000);
      return;
    }

    const score = outcome.attempts.find(
      (attempt) => attempt.converterId === outcome.converterId && attempt.ok,
    )?.score;
    if (outcome.rewritten) {
      const leftover = state.repair?.leftover ?? 0;
      new Notice(
        `已用 AI 修复结果更新 ${target.name}（${source} · AI 修复${
          leftover > 0 ? ` · 仍残留 ${leftover} 处问题` : ""
        }）`,
        leftover > 0 ? 12000 : 8000,
      );
      return;
    }

    const extra = [
      source,
      score === undefined ? "" : `${score}/10`,
      state.localFormatted ? "本地整理" : "",
      state.repairAttempted ? "AI 修复未生效，保留整理后的原文" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    new Notice(`已转换为 ${target.name}（${extra}）`, state.repairAttempted ? 12000 : 6000);
  } catch (error) {
    logConversion("convert-error", { file: file.name, message: errorMessage(error) });
    new Notice(`转换失败：${conversionErrorText(error)}`, 12000);
  } finally {
    progress.finish();
  }
}

/** 状态栏进度：常驻显示、不截断、不自动消失；结束时移除元素 */
interface StatusProgress {
  stage: Stage;
  finish(): void;
}

/**
 * 长任务进度放状态栏。
 * 之前用 Notice：宽度有限、几秒后消失，长文案被截成一句「AI 修复第 1/3 段…」，
 * 用户根本看不出在干什么。状态栏可以一直挂着，还能显示耗时。
 */
function startProgress(plugin: FeatureHost, file: TFile): StatusProgress {
  const started = Date.now();
  let text = `AnyToMd · 转换 ${file.name}`;
  let bar: HTMLElement | null = null;
  try {
    bar = plugin.addStatusBarItem();
    bar.addClass("obplugin-anytomd-status");
  } catch {
    bar = null;
  }

  const paint = (): void => {
    const seconds = Math.round((Date.now() - started) / 1000);
    const line = `${text} · ${seconds}s`.replace(/\s+/g, " ").trim();
    if (!bar) return;
    const withSetter = bar as HTMLElement & { setText?: (value: string) => void };
    if (typeof withSetter.setText === "function") withSetter.setText(line);
    else bar.textContent = line;
    bar.setAttribute("aria-label", line);
    bar.setAttribute("title", line);
  };

  const ticker = window.setInterval(paint, 1000);
  paint();

  return {
    stage: (next) => {
      text = next;
      paint();
    },
    finish: () => {
      window.clearInterval(ticker);
      bar?.remove();
    },
  };
}

function register(plugin: FeatureHost): FeatureRegistration {
  // 移动端没有 Node：不注册菜单，避免点开才发现不能用
  if (!getNodeRequire()) {
    return { dispose: () => undefined };
  }

  // 走能力登记表：右键菜单项也会出现在卡片齿轮的能力清单里（可隐藏 / 改名 / 换图标）
  plugin.addMenuItem({
    id: MENU_ID,
    title: MENU_TITLE,
    icon: "file-text",
    // 设置里关掉开关即时不再出现；勾选的转换器里只要有一个支持该格式就显示
    match: (file) => {
      if (plugin.settings.anyToMd?.enabled === false) return false;
      if (!(file instanceof TFile)) return false;
      return selectedConverters(plugin.settings.anyToMd?.converters).some((converter) =>
        supportsPath(converter, file.path),
      );
    },
    run: (file) => {
      if (file instanceof TFile) void convertFromMenu(plugin, file);
    },
  });

  return { dispose: () => undefined };
}

export const anyToMdFeature: FeatureModule = {
  id: "any-to-md",
  name: "AnyToMd",
  register,
  settingsCard: anyToMdSettingsCard,
};
