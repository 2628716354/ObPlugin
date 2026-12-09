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

const COMMANDS: WikiCommandName[] = ["ingest", "explore", "query", "lint", "init"];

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
    name: "explore",
    usage: "/explore [主题]",
    description: "写一篇通俗易懂又有知识含量的短篇存进 drafts；不带参数则随机选题",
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
    name: "init",
    usage: "/init",
    description: "初始化 Wiki 目录（默认 raw / wiki / drafts / legacy + index.md + log.md，目录可在设置中调整）",
  },
];

/**
 * 斜杠命令显示偏好。
 * `order` 始终包含全部命令（用户调整后的顺序），`hidden` 只影响输入 `/` 时的补全菜单；
 * 手动输入完整命令仍然可用，避免隐藏后功能被彻底砍掉。
 */
export interface SlashCommandPrefs {
  hidden: WikiCommandName[];
  order: WikiCommandName[];
}

export function defaultSlashCommandPrefs(): SlashCommandPrefs {
  return { hidden: [], order: [...COMMANDS] };
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** v1.33.2 之前写进 data.json 的默认顺序；只迁移「完全等于旧默认」的配置，不覆盖用户手动排序 */
const LEGACY_DEFAULT_ORDER: WikiCommandName[] = ["ingest", "query", "lint", "explore", "init"];

/** 规整持久化数据：丢弃未知命令、去重，并把漏掉的命令按默认顺序补齐 */
export function normalizeSlashCommandPrefs(value: unknown): SlashCommandPrefs {
  const data =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};

  const hidden: WikiCommandName[] = [];
  for (const name of stringArray(data.hidden)) {
    const command = name.trim().toLowerCase() as WikiCommandName;
    if (COMMANDS.includes(command) && !hidden.includes(command)) hidden.push(command);
  }

  const order: WikiCommandName[] = [];
  for (const name of stringArray(data.order)) {
    const command = name.trim().toLowerCase() as WikiCommandName;
    if (COMMANDS.includes(command) && !order.includes(command)) order.push(command);
  }
  for (const command of COMMANDS) {
    if (!order.includes(command)) order.push(command);
  }
  if (order.join(",") === LEGACY_DEFAULT_ORDER.join(",")) {
    return { hidden, order: [...COMMANDS] };
  }
  return { hidden, order };
}

/**
 * 把弹窗里的行（含显隐状态）组装成偏好并规整。
 * 弹窗关闭即保存时走这里，保证存储内容与"全部显示 / 恢复默认 / 拖拽排序"后的界面一致。
 */
export function prefsFromRows(rows: { name: WikiCommandName; visible: boolean }[]): SlashCommandPrefs {
  return normalizeSlashCommandPrefs({
    hidden: rows.filter((row) => !row.visible).map((row) => row.name),
    order: rows.map((row) => row.name),
  });
}

/** 按用户顺序返回可见命令，供输入框补全菜单使用 */
export function visibleSlashCommands(prefs: SlashCommandPrefs): SlashCommandInfo[] {
  const result: SlashCommandInfo[] = [];
  for (const name of prefs.order) {
    if (prefs.hidden.includes(name)) continue;
    const command = SLASH_COMMANDS.find((item) => item.name === name);
    if (command) result.push(command);
  }
  return result;
}

/** 设置卡片上的一行摘要 */
export function slashCommandSummary(prefs: SlashCommandPrefs): string {
  const count = visibleSlashCommands(prefs).length;
  return count === COMMANDS.length ? "全部显示" : `显示 ${count} / ${COMMANDS.length}`;
}
