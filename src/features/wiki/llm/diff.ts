/**
 * 行级差异（LCS）。
 *
 * 纯函数、不依赖 obsidian / DOM：ACP 写文件前展示改动预览、审计记录都复用这里。
 * 行数过大时退化为「整段删除 + 整段新增」，避免 O(n*m) 表格占用过多内存。
 */

export type DiffLineKind = "context" | "add" | "delete";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

export interface DiffHunk {
  /** 旧文件起始行号（1 起） */
  oldStart: number;
  /** 旧文件行数，0 表示纯新增 */
  oldLines: number;
  /** 新文件起始行号（1 起） */
  newStart: number;
  /** 新文件行数，0 表示纯删除 */
  newLines: number;
  lines: DiffLine[];
}

/** 单侧行数上限：超过后不再计算 LCS，直接整段替换 */
const MAX_DIFF_LINES = 1500;
/** 每个差异块前后保留的上下文行数 */
const CONTEXT_LINES = 3;

function splitLines(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").split("\n");
}

interface Op {
  kind: DiffLineKind;
  text: string;
}

/** 大文件的退化差异：旧内容全删、新内容全增 */
function fallbackOps(oldLines: string[], newLines: string[]): Op[] {
  const ops: Op[] = [];
  for (const text of oldLines) ops.push({ kind: "delete", text });
  for (const text of newLines) ops.push({ kind: "add", text });
  return ops;
}

/** 用 LCS 生成逐行操作序列 */
function lcsOps(oldLines: string[], newLines: string[]): Op[] {
  const n = oldLines.length;
  const m = newLines.length;
  if (n > MAX_DIFF_LINES || m > MAX_DIFF_LINES) return fallbackOps(oldLines, newLines);

  // dp[i][j] = oldLines[i..] 与 newLines[j..] 的最长公共子序列长度
  const dp: Uint32Array[] = [];
  for (let i = 0; i <= n; i += 1) dp.push(new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] =
        oldLines[i] === newLines[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ kind: "context", text: oldLines[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ kind: "delete", text: oldLines[i] });
      i += 1;
    } else {
      ops.push({ kind: "add", text: newLines[j] });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ kind: "delete", text: oldLines[i] });
    i += 1;
  }
  while (j < m) {
    ops.push({ kind: "add", text: newLines[j] });
    j += 1;
  }
  return ops;
}

/** 把操作序列按上下文分组为 hunk */
function toHunks(ops: Op[]): DiffHunk[] {
  const changeIndexes: number[] = [];
  for (let index = 0; index < ops.length; index += 1) {
    if (ops[index].kind !== "context") changeIndexes.push(index);
  }
  if (changeIndexes.length === 0) return [];

  // 每个改动向两侧扩展到上下文，再合并重叠区间
  interface Range {
    start: number;
    end: number;
  }
  const ranges: Range[] = [];
  for (const index of changeIndexes) {
    const start = Math.max(0, index - CONTEXT_LINES);
    const end = Math.min(ops.length - 1, index + CONTEXT_LINES);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  // 预先计算每个操作位置之前的旧/新行号
  const oldBefore: number[] = new Array(ops.length + 1).fill(0);
  const newBefore: number[] = new Array(ops.length + 1).fill(0);
  for (let index = 0; index < ops.length; index += 1) {
    let oldCount = oldBefore[index];
    let newCount = newBefore[index];
    if (ops[index].kind !== "add") oldCount += 1;
    if (ops[index].kind !== "delete") newCount += 1;
    oldBefore[index + 1] = oldCount;
    newBefore[index + 1] = newCount;
  }

  return ranges.map((range) => {
    const lines = ops.slice(range.start, range.end + 1);
    const oldLines = lines.filter((line) => line.kind !== "add").length;
    const newLines = lines.filter((line) => line.kind !== "delete").length;
    return {
      oldStart: oldBefore[range.start] + 1,
      oldLines,
      newStart: newBefore[range.start] + 1,
      newLines,
      lines,
    };
  });
}

/** 计算两段文本的行级差异；内容相同时返回空数组 */
export function diffLines(oldText: string, newText: string): DiffHunk[] {
  if (oldText === newText) return [];
  return toHunks(lcsOps(splitLines(oldText), splitLines(newText)));
}

/** 格式化为近似 unified diff 的文本（用于弹窗预览与审计） */
export function formatDiff(hunks: DiffHunk[]): string {
  const blocks: string[] = [];
  for (const hunk of hunks) {
    const header = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
    const body = hunk.lines.map((line) => {
      const prefix = line.kind === "add" ? "+" : line.kind === "delete" ? "-" : " ";
      return `${prefix}${line.text}`;
    });
    blocks.push([header, ...body].join("\n"));
  }
  return blocks.join("\n");
}

/** 统计新增 / 删除行数，用于权限弹窗的摘要行 */
export function diffStat(hunks: DiffHunk[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "add") added += 1;
      else if (line.kind === "delete") removed += 1;
    }
  }
  return { added, removed };
}
