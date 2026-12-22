/**
 * Markdown 源码掩码：把围栏代码块与行内代码替换成等长空格（保留换行与字符偏移）。
 *
 * 用于「在整篇源码上找链接 / 强调，但跳过代码里长得像语法的内容」。
 * 偏移不变，调用方可以直接用匹配到的下标去切原文或判断是否落在代码区。
 */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/;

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
