/**
 * remark 树文本节点切分：wiki 图片与 wiki 链接共用同一遍历。
 *
 * 只改写 text 节点，其余节点递归下钻（代码块 / 行内代码保持原样）；
 * `split` 返回 null 表示这段文本无需改写，返回节点数组则替换该 text 节点。
 */
export interface TreeParent {
  children?: unknown[];
}

interface TreeChild {
  type?: string;
  value?: string;
  children?: unknown[];
}

export function rewriteTextNodes(
  parent: TreeParent,
  split: (value: string) => unknown[] | null,
): void {
  if (!Array.isArray(parent.children)) return;

  const next: unknown[] = [];
  for (const child of parent.children as TreeChild[]) {
    if (child.type === "text" && typeof child.value === "string") {
      const parts = split(child.value);
      if (parts) {
        next.push(...parts);
        continue;
      }
      next.push(child);
      continue;
    }

    rewriteTextNodes(child, split);
    next.push(child);
  }

  parent.children = next;
}
