/**
 * 轻量模糊匹配（替代 fuzzysort）。
 *
 * 面板搜索只关心「有没有匹配」（旧代码用 `score > -100000` 这种极宽松阈值），
 * 不需要排序与高亮。这里保留同样的语义：大小写不敏感、字符按顺序出现即可，
 * 连续子串优先；找不到子序列返回 -Infinity，调用方沿用原来的阈值判断即可。
 */

/** 分数越高越匹配；完全相等为 0，无匹配为 -Infinity。 */
export function fuzzyScore(query: string, text: string): number {
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  const haystack = text.toLowerCase();

  // 连续子串：和 fuzzysort 一样给最高优先级，忽略出现位置的轻微惩罚。
  const substringAt = haystack.indexOf(needle);
  if (substringAt >= 0) {
    return -(substringAt * 2 + (haystack.length - needle.length) * 0.1) || 0;
  }

  // 子序列：逐字符向后找，累计跳过的字符作为惩罚。
  let needleIndex = 0;
  let first = -1;
  let last = -1;
  let skipped = 0;
  for (let i = 0; i < haystack.length && needleIndex < needle.length; i += 1) {
    if (haystack[i] !== needle[needleIndex]) continue;
    if (first < 0) first = i;
    else skipped += i - last - 1;
    last = i;
    needleIndex += 1;
  }
  if (needleIndex < needle.length) return Number.NEGATIVE_INFINITY;

  return -(first * 2 + skipped * 8 + (haystack.length - needle.length));
}

/** 语义等价于旧的 `fuzzysort.single(query, text)?.score > -100000`。 */
export function fuzzyMatches(query: string, text: string): boolean {
  return fuzzyScore(query, text) > -100000;
}
