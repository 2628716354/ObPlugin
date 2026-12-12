/**
 * 「AnyToMd」功能：把 Word / PPT / Excel / ODF / RTF / EPUB / CSV / PDF 转成 Markdown。
 *
 * 交互只有一处入口：在文件列表里右键受支持的文件 → 「AnyToMd：转换为 Markdown」，
 * 结果写到同目录同名 .md（不覆盖已有文件）。
 *
 * 转换在设置面板里可以勾选多个（按勾选顺序依次尝试），并可选开启 AI 打分：
 * 每个转换结果先让模型打 1~10 分，达标就用、不达标换下一个；全都不达标时把
 * 得分最高的半成品交给模型修复。打分与修复都用 Wiki 模块已有的服务商配置。
 *
 * 仅桌面端生效（转换器要么靠 Node 的 require 加载，要么要起子进程），移动端不注册菜单。
 */
import { Notice, TFile } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { openPluginSettings } from "../../core/host/plugin-settings";
import { getNodeRequire } from "../../core/node";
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
  writeConversionMarkdown,
} from "./convert";
import { converterById, selectedConverters, supportsPath } from "./converters";
import { runPipeline, type PipelineConverter } from "./pipeline";
import { inspectMarkdown, issueLines, issueSummary, type QualityIssue } from "./quality";
import { converterStatus } from "./runtime";
import { anyToMdSettingsCard } from "./settings-card";

/** 右键菜单项标题（同时也是去重用的贡献点 id，见 core/host/menu.ts） */
const MENU_ID = "any-to-md";
const MENU_TITLE = "AnyToMd：转换为 Markdown";

/** 让模型给一份转换结果打分；打分不可用（没配 Key / 请求失败 / 解析不出）返回 null */
async function scoreMarkdown(
  plugin: FeatureHost,
  file: TFile,
  input: { converterId: string; markdown: string },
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

  const first = await ask(false);
  if (!first.ok) {
    new Notice(`AnyToMd：AI 打分不可用（${first.message}），直接使用该转换结果`, 8000);
    return null;
  }
  const score = parseScore(first.text);
  if (score) return score;

  const second = await ask(true);
  const retried = second.ok ? parseScore(second.text) : null;
  if (retried) return retried;

  new Notice("AnyToMd：AI 打分结果无法解析，直接使用该转换结果", 6000);
  return null;
}

/**
 * 让模型修复得分最高的半成品：长文分段修，单段失败只影响那一段；拿不到任何可用结果返回 null。
 * 分段而不是整篇回写，是因为整篇的长文会撞模型输出上限、后半截直接丢。
 */
async function rewriteMarkdown(
  plugin: FeatureHost,
  file: TFile,
  input: { converterId: string; markdown: string; score?: number; reason: string },
  onProgress: (text: string) => void,
): Promise<string | null> {
  if (!rewriteWithinBudget(input.markdown)) {
    new Notice(
      `AnyToMd：转换结果超过 ${MAX_REWRITE_TOTAL} 字，不再交给 AI 修复（避免截断丢内容）`,
      8000,
    );
    return null;
  }

  const chunks = splitForRewrite(input.markdown);
  const fixed: string[] = [];
  const leftover: QualityIssue[] = [];
  let repaired = 0;

  /** 让模型修一段；失败返回空文本（提示由调用方决定） */
  const repair = async (
    markdown: string,
    part: number,
    previousIssues?: string[],
  ): Promise<{ text: string; message?: string }> => {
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
    if (!result.ok) return { text: "", message: result.message };
    return { text: unwrapFence(result.text) };
  };

  for (let index = 0; index < chunks.length; index += 1) {
    const part = index + 1;
    const label = chunks.length > 1 ? `第 ${part}/${chunks.length} 段` : "全文";
    onProgress(`AI 正在修复${label}…`);

    const first = await repair(chunks[index], part);
    let text = first.text;
    let issues = text ? inspectMarkdown(text) : [];

    // 本地结构校验没通过（代码还拍平 / 页码还在 / 段落还是碎的）：带着问题清单重试一次
    if (text && issues.length > 0) {
      onProgress(`${label}有 ${issues.length} 处没修干净，正在重试…`);
      const second = await repair(chunks[index], part, issueLines(issues));
      const secondIssues = second.text ? inspectMarkdown(second.text) : [];
      if (second.text && secondIssues.length < issues.length) {
        text = second.text;
        issues = secondIssues;
      }
    }

    if (!text) {
      // 单段失败保留原文：整篇作废等于白转一次，局部没修总比丢掉强
      fixed.push(chunks[index]);
      if (first.message) {
        new Notice(`AI 修复${label}失败（${first.message}），该段保留原样`, 6000);
      }
      continue;
    }

    fixed.push(text);
    repaired += 1;
    leftover.push(...issues);
  }

  if (repaired === 0) {
    new Notice("AnyToMd：AI 修复没有返回可用结果，保留原始转换结果", 8000);
    return null;
  }
  // 重试后仍有残留：如实告诉用户，别让一份"看起来修过"的稿子被当成干净素材
  if (leftover.length > 0) {
    new Notice(
      `AI 修复后仍有 ${leftover.length} 处结构问题：${issueSummary(leftover)}。可换转换器或换更强的模型再试`,
      12000,
    );
  }
  return fixed.join("\n\n");
}

/** 右键菜单点击：按勾选顺序逐个转换 → AI 打分择优 → 必要时 AI 修复 → 落盘 */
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
  const progress = new Notice(`正在转换 ${file.name}…`, 0);
  try {
    const outcome = await runPipeline(
      { converters: usable, aiEnabled: ai.enabled, threshold: ai.threshold },
      {
        convert: (id) => convertToMarkdown(plugin, file, converterById(id)),
        score: (input) => scoreMarkdown(plugin, file, input),
        rewrite: (input) =>
          rewriteMarkdown(plugin, file, input, (text) => progress.setMessage(text)),
        onProgress: (text) => progress.setMessage(text),
      },
    );

    progress.hide();
    if (outcome.status === "failed") {
      new Notice(`AnyToMd 转换失败：${conversionErrorText(outcome.message)}`, 12000);
      return;
    }

    const targetName = await writeConversionMarkdown(plugin, file, outcome.markdown);
    const source = converterById(outcome.converterId).name;
    // 把「用了哪个转换器 / 打了几分 / 有没有 AI 修复」一次说清，方便用户判断这份稿子可不可信
    const score = outcome.attempts.find(
      (attempt) => attempt.converterId === outcome.converterId && attempt.ok,
    )?.score;
    const extra = [
      source,
      score === undefined ? "" : `${score}/10`,
      outcome.rewritten ? "AI 修复" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    new Notice(`已转换为 ${targetName}（${extra}）`, 6000);
  } catch (error) {
    progress.hide();
    new Notice(`转换失败：${conversionErrorText(error)}`, 12000);
  }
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
