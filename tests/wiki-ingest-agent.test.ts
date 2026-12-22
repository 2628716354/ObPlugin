import { describe, expect, it } from "vitest";
import {
  buildAgentIngestPrompt,
  diffPageSnapshots,
} from "../src/features/wiki/logic/ingest";
import { wikiSnapshotPaths } from "../src/features/wiki/logic/paths";

describe("ingest 前后快照对比", () => {
  it("区分新建、修改、删除", () => {
    const diff = diffPageSnapshots(
      { "AWiki/wiki/a.md": "# A", "AWiki/wiki/b.md": "# B" },
      { "AWiki/wiki/a.md": "# A2", "AWiki/wiki/c.md": "# C" },
    );
    expect(diff.created).toEqual(["AWiki/wiki/c.md"]);
    expect(diff.updated).toEqual(["AWiki/wiki/a.md"]);
    expect(diff.deleted).toEqual(["AWiki/wiki/b.md"]);
  });

  it("内容不变时三项都为空", () => {
    const same = { "AWiki/wiki/a.md": "# A" };
    expect(diffPageSnapshots(same, { ...same })).toEqual({
      created: [],
      updated: [],
      deleted: [],
    });
  });
});

describe("Agent 直写提示词", () => {
  const base = {
    root: "AWiki",
    notePath: "AWiki/raw/素材.md",
    tags: { enabled: true, max: 5, existing: ["主题/子主题"] },
    catalog: ["- 主题/a.md | A | 主题/子主题"],
  };

  it("要求代理自己读取素材并写入 wiki 目录", () => {
    const prompt = buildAgentIngestPrompt(base);
    expect(prompt).toContain("AWiki/raw/素材.md");
    expect(prompt).toContain("AWiki/wiki/");
    expect(prompt).toContain("禁止删除任何文件");
    expect(prompt).toContain("禁止使用 `..` 越界");
  });

  it("带上打标签规则与已有页面清单", () => {
    const prompt = buildAgentIngestPrompt(base);
    expect(prompt).toContain("每页 2~5 个");
    expect(prompt).toContain("主题/子主题");
    expect(prompt).toContain("主题/a.md | A");
  });

  it("关闭标签时不生成 tags 字段", () => {
    const prompt = buildAgentIngestPrompt({
      ...base,
      tags: { enabled: false, max: 5, existing: [] },
    });
    expect(prompt).toContain("不要写入标签");
    expect(prompt).not.toContain("每页 2~5 个");
  });

  it("根目录为空时按 Vault 根目录处理", () => {
    const prompt = buildAgentIngestPrompt({ ...base, root: "" });
    expect(prompt).toContain("Vault 根目录");
    expect(prompt).toContain("wiki/");
  });

  it("要求代理补反向链接、标注矛盾并遵守建页粒度", () => {
    const prompt = buildAgentIngestPrompt(base);
    expect(prompt).toContain("回补指向新页面");
    expect(prompt).toContain("> [!contradiction]");
    expect(prompt).toContain("建页粒度");
    expect(prompt).toContain("删掉这一页会丢什么");
  });
});

describe("ingest 快照路径", () => {
  it("包含页面目录与索引文件，不含 raw/legacy", () => {
    const paths = wikiSnapshotPaths("AWiki");
    expect(paths).toContain("AWiki/wiki");
    expect(paths).toContain("AWiki/index.md");
    expect(paths).toContain("AWiki/tags.md");
    expect(paths).toContain("AWiki/log.md");
    expect(paths).toContain("AWiki/todo.md");
    expect(paths.some((path) => path.includes("/raw"))).toBe(false);
    expect(paths.some((path) => path.includes("/legacy"))).toBe(false);
  });

  it("根目录为空时落在 Vault 根", () => {
    expect(wikiSnapshotPaths("")).toContain("index.md");
    expect(wikiSnapshotPaths("")).toContain("wiki");
  });
});
