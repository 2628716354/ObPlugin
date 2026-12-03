/**
 * 对话面板的 Wiki 斜杠命令解析。
 *
 * `/init`、`/ingest [笔记]`、`/query 问题`、`/lint`、`/help`；
 * 不认识或没有 `/` 开头时返回 null，按普通对话处理。
 */

export type WikiCommandName = "init" | "ingest" | "query" | "lint" | "help";

export interface ParsedSlashCommand {
  name: WikiCommandName;
  arg: string;
}

export interface SlashCommandInfo {
  name: WikiCommandName;
  usage: string;
  description: string;
}

const COMMANDS: WikiCommandName[] = ["init", "ingest", "query", "lint", "help"];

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
    description: "初始化 Wiki 目录（raw / wiki / drafts / legacy + index.md + log.md）",
  },
  {
    name: "ingest",
    usage: "/ingest [[笔记]]",
    description: "让 AI 把指定笔记整理成 Wiki 页面（可省略笔记名，用当前笔记）",
  },
  {
    name: "query",
    usage: "/query 问题",
    description: "基于 Wiki 页面回答问题",
  },
  {
    name: "lint",
    usage: "/lint",
    description: "检查断链、缺标题、重复标题与空页面",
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
