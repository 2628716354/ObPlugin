import { describe, expect, it } from "vitest";
import { parseMarkdown, stripYamlFrontmatter } from "../src/features/export/markdown/parse";
import { degradeNoteEmbeds, expandNoteEmbeds } from "../src/features/export/markdown/note-embed";
import { wikiLinkText } from "../src/features/export/markdown/wiki-link";

/** 收集树里的可见文字（含代码节点，便于断言「代码里保持原样」） */
function collect(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== "object") return out;
  const typed = node as { type?: string; value?: unknown; children?: unknown[] };
  if (typed.type === "text" || typed.type === "code" || typed.type === "inlineCode") {
    out.push(String(typed.value ?? ""));
  }
  for (const child of typed.children ?? []) collect(child, out);
  return out;
}

function textOf(markdown: string): string {
  return collect(parseMarkdown(markdown)).join("");
}

describe("YAML front matter", () => {
  it("开头的属性区块不进正文", () => {
    const text = textOf("---\ntitle: 潮汐\ntags: [a]\n---\n\n# 正文");
    expect(text).toBe("正文");
    expect(stripYamlFrontmatter("---\na: 1\n---\n正文")).toBe("正文");
  });

  it("没有闭合分隔线时原样保留", () => {
    expect(stripYamlFrontmatter("---\n正文")).toBe("---\n正文");
    expect(stripYamlFrontmatter("# 正文")).toBe("# 正文");
  });
});

describe("wiki 链接显示", () => {
  it("别名 / 目标名 / 小节", () => {
    expect(wikiLinkText("笔记")).toBe("笔记");
    expect(wikiLinkText("笔记|别名")).toBe("别名");
    expect(wikiLinkText("#小节")).toBe("小节");
    expect(wikiLinkText("笔记#小节")).toBe("笔记 > 小节");
    // 表格里的转义管道符按字面处理，不当作别名分隔
    expect(wikiLinkText("笔记\\|别名")).toBe("笔记|别名");
  });

  it("解析后正文不再出现双括号", () => {
    const text = textOf("参见 [[笔记|别名]] 与 [[#小节]]");
    expect(text).toContain("别名");
    expect(text).toContain("小节");
    expect(text).not.toContain("[[");
  });

  it("代码块里的双链保持原样", () => {
    const text = textOf("```\n[[笔记]]\n```");
    expect(text).toContain("[[笔记]]");
  });
});

describe("![[笔记]] 内联与降级", () => {
  const notes: Record<string, string> = {
    A: "A 正文\n\n![[B]]\n\nA 结尾",
    B: "---\ntitle: B\n---\n# 乙\n\n乙正文",
  };
  const lookup = async (target: string) =>
    notes[target] ? { path: target, markdown: notes[target] } : null;

  it("整行嵌入展开为正文，并去掉被嵌入笔记的 front matter", async () => {
    const result = await expandNoteEmbeds("前\n\n![[A]]\n\n后", lookup);
    expect(result).toContain("A 正文");
    expect(result).toContain("乙正文");
    expect(result).not.toContain("title: B");
  });

  it("环检测：A 嵌 B、B 又嵌 A 时不会无限展开", async () => {
    const cyclic: Record<string, string> = { A: "![[B]]", B: "![[A]]" };
    const result = await expandNoteEmbeds("![[A]]", async (target) =>
      cyclic[target] ? { path: target, markdown: cyclic[target] } : null,
    );
    expect(result.length).toBeLessThan(100);
  });

  it("代码块 / 小节嵌入 / 找不到目标时保持原样", async () => {
    expect(await expandNoteEmbeds("```\n![[A]]\n```", lookup)).toContain("![[A]]");
    expect(await expandNoteEmbeds("![[A#小节]]", lookup)).toBe("![[A#小节]]");
    expect(await expandNoteEmbeds("![[不存在]]", lookup)).toBe("![[不存在]]");
  });

  it("降级：把行内笔记嵌入换成笔记名", () => {
    const tree = parseMarkdown("前 ![[某笔记|别名]] 后 ![[另一篇]] ![[图.png]]");
    degradeNoteEmbeds(
      tree,
      (linkpath) => linkpath.endsWith("某笔记") || linkpath === "另一篇",
    );
    const text = collect(tree).join("");
    expect(text).toContain("别名");
    expect(text).toContain("另一篇");
    expect(text).not.toContain("某笔记]]");
  });
});
