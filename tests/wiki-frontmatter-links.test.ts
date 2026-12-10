import { describe, expect, it } from "vitest";
import { lintWiki } from "../src/features/wiki/logic/lint";
import {
  buildLintOutlinePrompt,
  buildLintRewritePrompt,
} from "../src/features/wiki/logic/lint-agent";
import {
  findFrontmatterLinks,
  removeFrontmatterKeys,
  stripAuthorLinks,
} from "../src/features/wiki/logic/tags";

const clipped = [
  "---",
  "title: 一线大厂的Git规范",
  'author: "[[苏三说技术]]"',
  "source: https://juejin.cn/post/777",
  "tags: [clippings]",
  "---",
  "# 一线大厂的Git规范",
  "",
  "正文 [[相关笔记]]。",
].join("\n");

describe("frontmatter 属性链接", () => {
  it("识别 author 里的 wiki 链接", () => {
    expect(findFrontmatterLinks(clipped)).toEqual([
      { key: "author", target: "苏三说技术", raw: "[[苏三说技术]]" },
    ]);
  });

  it("正文里的 wiki 链接不算属性链接", () => {
    expect(findFrontmatterLinks("# T\n\n[[相关笔记]]")).toEqual([]);
  });

  it("支持 YAML 块列表与别名锚点", () => {
    const content = ["---", "author:", '  - "[[作者A|别名]]"', "---", "# T"].join("\n");
    expect(findFrontmatterLinks(content)).toEqual([
      { key: "author", target: "作者A", raw: "[[作者A|别名]]" },
    ]);
  });

  it("删除 author 属性但保留其它键与正文", () => {
    const after = removeFrontmatterKeys(clipped, ["author"]);
    expect(after).toContain("title: 一线大厂的Git规范");
    expect(after).toContain("source: https://juejin.cn/post/777");
    expect(after).toContain("tags: [clippings]");
    expect(after).not.toContain("author");
    expect(after).toContain("正文 [[相关笔记]]。");
  });

  it("删除后 frontmatter 为空时移除整块", () => {
    const content = ["---", "author: [[作者]]", "---", "# T", "正文"].join("\n");
    expect(removeFrontmatterKeys(content, ["author"])).toBe("# T\n正文");
  });

  it("没有匹配属性时原样返回", () => {
    expect(removeFrontmatterKeys(clipped, ["creator"])).toBe(clipped);
  });
});

describe("stripAuthorLinks（确定性清理）", () => {
  it("删除 YAML 块列表形式的 author 链接", () => {
    const content = [
      "---",
      'title: "WPF与WinForms自定义控件开发"',
      'source: "https://www.cnblogs.com/chinaxz/p/23887187"',
      "author:",
      '  - "[[chinaxz]]"',
      "tags:",
      '  - "clippings"',
      "---",
      "# 标题",
    ].join("\n");
    const after = stripAuthorLinks(content);
    expect(after).not.toContain("author");
    expect(after).not.toContain("chinaxz]]");
    expect(after).toContain('source: "https://www.cnblogs.com/chinaxz/p/23887187"');
    expect(after).toContain("tags:");
    expect(after).toContain("# 标题");
  });

  it("纯文本作者名不动", () => {
    const content = ["---", "author: 张三", "---", "# T"].join("\n");
    expect(stripAuthorLinks(content)).toBe(content);
  });

  it("其它属性里的链接不归它管", () => {
    const content = ["---", 'source: "[[某笔记]]"', "---", "# T"].join("\n");
    expect(stripAuthorLinks(content)).toBe(content);
  });

  it("没有 frontmatter 时原样返回", () => {
    expect(stripAuthorLinks("# T\n\n[[链接]]")).toBe("# T\n\n[[链接]]");
  });

  it("清理后不再被 lint 报出属性链接", () => {
    const issues = lintWiki([{ path: "wiki/a.md", content: stripAuthorLinks(clipped) }]);
    expect(issues.some((issue) => issue.kind === "frontmatter-link")).toBe(false);
  });
});

describe("lint 检查属性链接", () => {
  it("报告 author 链接", () => {
    const issues = lintWiki([{ path: "AWiki/wiki/git.md", content: clipped }]);
    expect(issues.some((issue) => issue.kind === "frontmatter-link" && issue.key === "author")).toBe(
      true,
    );
  });

  it("提示词包含全量目录与禁止属性链接的约束", () => {
    const pages = [
      {
        path: "AWiki/wiki/git.md",
        title: "Git 规范",
        tags: ["clippings"],
        body: "# Git 规范\n\n正文",
      },
    ];
    const outline = buildLintOutlinePrompt({
      root: "AWiki",
      pages,
      issues: [],
      index: "",
      maxTags: 5,
    });
    expect(outline).toContain("页面目录");
    expect(outline).toContain("重点页面正文节选");
    // 禁止属性链接写在改写阶段（真正产出正文的那一轮）
    const rewrite = buildLintRewritePrompt({
      root: "AWiki",
      pages,
      issues: [],
      maxTags: 5,
    });
    expect(rewrite).toContain("frontmatter 的 author");
  });

  it("问题页优先获得正文节选", () => {
    const prompt = buildLintOutlinePrompt({
      root: "",
      pages: [
        { path: "wiki/a.md", title: "A", tags: [], body: "# A\n\n正常页面" },
        { path: "wiki/b.md", title: "B", tags: [], body: "# B\n\n有问题的页面" },
      ],
      issues: [{ kind: "empty-page", path: "wiki/b.md", detail: "页面内容为空" }],
      index: "",
      maxTags: 5,
    });
    expect(prompt.indexOf("wiki/b.md")).toBeLessThan(prompt.indexOf("### wiki/a.md"));
  });
});
