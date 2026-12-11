/**
 * 图标清单的纯逻辑（供图标选择器使用）：规整 + 关键词过滤，不依赖 obsidian / DOM。
 *
 * `getIconIds()` 会同时给出 `lucide-x` 与 `x` 这类重复项，展示前统一按去掉
 * `lucide-` 前缀后的名字去重；保留原始 id 回写设置（`setIcon` 两种写法都认）。
 */

export interface IconChoice {
  /** 回写设置用的原始 id */
  id: string;
  /** 展示名（去掉 lucide- 前缀） */
  name: string;
}

const LUCIDE_PREFIX = "lucide-";

export function displayIconName(id: string): string {
  return id.startsWith(LUCIDE_PREFIX) ? id.slice(LUCIDE_PREFIX.length) : id;
}

/** 规整图标清单：按展示名去重，保持 Obsidian 给出的顺序 */
export function normalizeIconChoices(ids: string[]): IconChoice[] {
  const seen = new Set<string>();
  const result: IconChoice[] = [];
  for (const raw of ids) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!id) continue;
    const name = displayIconName(id);
    if (seen.has(name)) continue;
    seen.add(name);
    result.push({ id, name });
  }
  return result;
}

/**
 * 按关键词过滤：空格分词、全部命中才算匹配；默认最多 240 条，
 * 避免一次往弹窗里塞两千个节点（继续输入即可缩小范围）。
 */
export function filterIconChoices(
  choices: IconChoice[],
  query: string,
  limit = 240,
): IconChoice[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matched =
    terms.length === 0
      ? choices
      : choices.filter((choice) => {
          const name = choice.name.toLowerCase();
          return terms.every((term) => name.includes(term));
        });
  return limit > 0 ? matched.slice(0, limit) : matched;
}
