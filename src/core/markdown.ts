/**
 * Markdown 源码掩码：把围栏代码块与行内代码替换成等长空格（保留换行与字符偏移）。
 *
 * 用于「在整篇源码上找链接 / 强调，但跳过代码里长得像语法的内容」。
 * 偏移不变，调用方可以直接用匹配到的下标去切原文或判断是否落在代码区。
 */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/;
/** 宽松围栏行匹配（供只需区分「行内是否在围栏里」的纯文本扫描使用） */
const LOOSE_FENCE_LINE = /^\s*(`{3,}|~{3,})/;

/** 逐行扫描围栏状态的结果：更新后的围栏标记，以及当前行是否围栏行 */
export interface FenceStep {
  fence: string;
  isFenceLine: boolean;
}

/**
 * 围栏代码块状态机的单步更新（`fence` 为空串表示不在围栏内）。
 * `stripObsidianComments` 与导出时的 `expandNoteEmbeds` 都要「跳过围栏里的内容」，
 * 统一走这里，避免两处各维护一份开 / 关判定后慢慢分叉。
 */
export function stepFenceState(fence: string, line: string): FenceStep {
  const match = LOOSE_FENCE_LINE.exec(line);
  if (!match) return { fence, isFenceLine: false };
  const marker = match[1][0];
  if (!fence) return { fence: marker, isFenceLine: true };
  return { fence: marker === fence ? "" : fence, isFenceLine: true };
}

export function maskCode(content: string): string {
  const chars = content.split("");
  const blank = (start: number, end: number): void => {
    for (let index = Math.max(0, start); index < Math.min(chars.length, end); index += 1) {
      if (chars[index] !== "\n" && chars[index] !== "\r") chars[index] = " ";
    }
  };

  let fence: { char: string; length: number; start: number } | null = null;
  let offset = 0;
  for (const line of content.split("\n")) {
    const lineStart = offset;
    offset += line.length + 1;
    if (!fence) {
      const open = line.match(FENCE_OPEN);
      if (open) fence = { char: open[1][0], length: open[1].length, start: lineStart };
    } else {
      const close = line.match(FENCE_CLOSE);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        blank(fence.start, offset);
        fence = null;
      }
    }
  }
  if (fence) blank(fence.start, chars.length);

  // 行内代码：等长反引号串配对（围栏已屏蔽，不会把围栏反引号当行内代码）
  const current = chars.join("");
  const runs: { start: number; length: number }[] = [];
  const re = /`+/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(current))) {
    runs.push({ start: match.index, length: match[0].length });
  }
  let index = 0;
  while (index < runs.length) {
    const opener = runs[index];
    let closer = index + 1;
    while (closer < runs.length && runs[closer].length !== opener.length) closer += 1;
    if (closer < runs.length) {
      blank(opener.start, runs[closer].start + runs[closer].length);
      index = closer + 1;
    } else {
      index += 1;
    }
  }
  return chars.join("");
}

/**
 * 去掉 Obsidian 的 `%% 注释 %%`（阅读视图不可见，导出也不该出现）。
 *
 * 围栏代码块里的 `%%` 保持原样；整行都落在注释里时删掉整行，避免留下空行改变段落结构。
 */
export function stripObsidianComments(markdown: string): string {
  if (!markdown.includes("%%")) return markdown;

  const out: string[] = [];
  let fence = "";
  let inComment = false;

  for (const line of markdown.split(/\r?\n/)) {
    const step = stepFenceState(fence, line);
    fence = step.fence;
    if (step.isFenceLine || fence) {
      out.push(line);
      continue;
    }

    const startedInComment = inComment;
    let kept = "";
    let index = 0;
    while (index < line.length) {
      if (inComment) {
        const end = line.indexOf("%%", index);
        if (end < 0) break;
        inComment = false;
        index = end + 2;
      } else {
        const start = line.indexOf("%%", index);
        if (start < 0) {
          kept += line.slice(index);
          break;
        }
        kept += line.slice(index, start);
        inComment = true;
        index = start + 2;
      }
    }

    // 整行都落在注释里就删掉这行，避免留下一堆空行改变段落结构
    if (kept.length === 0 && (startedInComment || line.includes("%%"))) continue;
    out.push(kept);
  }

  return out.join("\n");
}
