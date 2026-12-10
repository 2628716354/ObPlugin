/**
 * 缩进检测（替代 detect-indent）。
 *
 * @settings 注释块里 YAML 可能被主题作者用 tab 缩进；js-yaml 不接受 tab，
 * 所以解析前要把 tab 换成主题实际使用的缩进宽度。这里复刻 detect-indent 的
 * 「统计缩进增量、优先忽略单个空格」策略，只返回 parse.ts 需要的三个字段。
 */

export interface DetectedIndent {
  amount: number;
  type: "space" | "tab";
  indent: string;
}

const INDENT_RE = /^(?:( )+|\t+)/;

function countIndents(text: string, ignoreSingleSpaces: boolean): Map<string, [number, number]> {
  const counts = new Map<string, [number, number]>();
  let previousSize = 0;
  let previousType = "";
  let key = "";

  for (const line of text.split("\n")) {
    if (!line) continue;
    const match = INDENT_RE.exec(line);
    if (!match) {
      previousSize = 0;
      previousType = "";
      continue;
    }

    const size = match[0].length;
    const type = match[1] ? "space" : "tab";
    if (ignoreSingleSpaces && type === "space" && size === 1) continue;
    if (type !== previousType) previousSize = 0;
    previousType = type;

    const difference = size - previousSize;
    previousSize = size;
    let uses = 1;
    let weight = 0;
    if (difference === 0) {
      uses = 0;
      weight = 1;
    } else {
      if (ignoreSingleSpaces && type === "space" && Math.abs(difference) === 1) continue;
      key = `${type === "space" ? "s" : "t"}${Math.abs(difference)}`;
    }
    const entry = counts.get(key);
    counts.set(key, entry ? [entry[0] + uses, entry[1] + weight] : [1, 0]);
  }
  return counts;
}

/** 与 detect-indent 一致：先排除单空格误判，全都没有缩进时再放宽统计。 */
export function detectIndent(text: string): DetectedIndent {
  let counts = countIndents(text, true);
  if (counts.size === 0) counts = countIndents(text, false);

  let bestKey: string | undefined;
  let maxUsed = 0;
  let maxWeight = 0;
  for (const [key, [used, weight]] of counts) {
    if (used > maxUsed || (used === maxUsed && weight > maxWeight)) {
      maxUsed = used;
      maxWeight = weight;
      bestKey = key;
    }
  }
  if (!bestKey) return { amount: 0, type: "space", indent: "" };

  const type = bestKey[0] === "s" ? "space" : "tab";
  const amount = Number(bestKey.slice(1));
  return { amount, type, indent: (type === "space" ? " " : "\t").repeat(amount) };
}
