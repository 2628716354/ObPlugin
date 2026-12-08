/**
 * 对话面板的 Wiki 斜杠命令解析。
 *
 * `/ingest [笔记]`、`/query 问题`、`/lint`、`/init`、`/explore [主题]`；
 * 不认识或没有 `/` 开头时返回 null，按普通对话处理。
 */

export type WikiCommandName = "init" | "ingest" | "query" | "lint" | "explore";

export interface ParsedSlashCommand {
  name: WikiCommandName;
  arg: string;
}

export interface SlashCommandInfo {
  name: WikiCommandName;
  usage: string;
  description: string;
}

const COMMANDS: WikiCommandName[] = ["ingest", "query", "lint", "explore", "init"];

export function parseSlashCommand(input: string): ParsedSlashCommand | null {
  const text = input.trim();
  if (!text.startsWith("/")) return null;

  const match = text.match(/^\/([A-Za-z]+)(?:\s+([\s\S]*))?$/);
  if (!match) return null;

  const name = match[1].toLowerCase() as WikiCommandName;
  if (!COMMANDS.includes(name)) return null;

  return { name, arg: (match[2] ?? "").trim() };
}

export const SLASH_COMMANDS: SlashCommandInfo[] = [
  {
    name: "ingest",
    usage: "/ingest [笔记]",
    description: "不带参数时批量整理 raw 下所有素材；指定笔记则只整理该篇（必须在 raw 内）",
  },
  {
    name: "query",
    usage: "/query 问题",
    description: "基于 Wiki 页面回答问题",
  },
  {
    name: "lint",
    usage: "/lint",
    description: "全局体检：检查断链、空页、重复、标签，并由 AI 做整体结构整理",
  },
  {
    name: "explore",
    usage: "/explore [主题]",
    description: "写一篇通俗易懂又有知识含量的短篇存进 drafts；不带参数则随机选题",
  },
  {
    name: "init",
    usage: "/init",
    description: "初始化 Wiki 目录（默认 raw / wiki / drafts / legacy + index.md + log.md，目录可在设置中调整）",
  },
];
