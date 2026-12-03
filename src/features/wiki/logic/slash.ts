/**
 * 对话面板的 Wiki 斜杠命令解析。
 *
 * `/init`、`/ingest [笔记]`、`/query 问题`、`/lint`、`/tag ...`、`/help`；
 * 不认识或没有 `/` 开头时返回 null，按普通对话处理。
 */

export type WikiCommandName = "init" | "ingest" | "query" | "lint" | "tag" | "help";

export interface ParsedSlashCommand {
  name: WikiCommandName;
  arg: string;
}

export interface SlashCommandInfo {
  name: WikiCommandName;
  usage: string;
  description: string;
}

const COMMANDS: WikiCommandName[] = ["init", "ingest", "query", "lint", "tag", "help"];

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
    name: "init",
    usage: "/init",
    description: "初始化 Wiki 目录（默认 raw / wiki / drafts / legacy + index.md + log.md，目录可在设置中调整）",
  },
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
    description: "检查断链、缺标题、重复标题、空页面与标签问题",
  },
  {
    name: "tag",
    usage: "/tag [list|rename 旧 新|remove 标签]",
    description: "查看标签统计；重命名或删除已有标签（不带参数等同 list）",
  },
  {
    name: "help",
    usage: "/help",
    description: "显示本帮助",
  },
];

export const SLASH_HELP = [
  "可用命令：",
  "",
  ...SLASH_COMMANDS.map((command) => `- \`${command.usage}\` ${command.description}`),
].join("\n");
