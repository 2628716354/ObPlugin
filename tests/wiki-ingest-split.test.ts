import { describe, expect, it } from "vitest";
import {
  mergeIngestPages,
  parseIngestResponse,
  splitIngestContent,
  type IngestPage,
} from "../src/features/wiki/logic/ingest";

describe("ingest 写入意图", () => {
  it("解析 action 字段", () => {
    const raw =
      '{"summary":"s","pages":[{"path":"a.md","title":"A","content":"# A","action":"append"}]}';
    expect(parseIngestResponse(raw).pages[0].action).toBe("append");
  });

  it("缺省或非法 action 不写入字段（按 create 处理）", () => {
    const raw =
      '{"summary":"s","pages":[{"path":"a.md","title":"A","content":"# A","action":"bogus"}]}';
    expect(parseIngestResponse(raw).pages[0]).not.toHaveProperty("action");
  });

  it("多段合并时 update 优先级高于 append", () => {
    const merged = mergeIngestPages([
      { path: "a.md", title: "A", content: "# A\n\nx", action: "append" },
      { path: "a.md", title: "A", content: "# A\n\ny", action: "update" },
    ]);
    expect(merged[0].action).toBe("update");
    expect(merged[0].content).toBe("# A\n\nx\n\ny");
  });
});

describe("ingest 长文分段", () => {
  it("短文不分段", () => {
    expect(splitIngestContent("hello", 100)).toEqual(["hello"]);
  });

  it("按标题切分，且每段不超过预算", () => {
    const content = Array.from(
      { length: 6 },
      (_, index) => `# 标题${index}\n\n${"正文内容".repeat(60)}`,
    ).join("\n\n");

    const chunks = splitIngestContent(content, 500);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(500);
    }
    // 内容不丢：拼接后应包含所有标题
    const joined = chunks.join("\n");
    for (let index = 0; index < 6; index++) expect(joined).toContain(`# 标题${index}`);
  });

  it("没有标题的超长内容按段落/字符切分", () => {
    const content = "一段很长但没有标题的正文。".repeat(200);
    const chunks = splitIngestContent(content, 400);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(400);
  });

  it("空内容返回一个空段", () => {
    expect(splitIngestContent("   ")).toEqual([""]);
  });
});

describe("ingest 分段结果合并", () => {
  const page = (path: string, title: string, content: string, tags: string[]): IngestPage => ({
    path,
    title,
    content,
    tags,
  });

  it("同一路径拼接正文并去掉重复一级标题", () => {
    const merged = mergeIngestPages([
      page("主题/a.md", "A", "# A\n\n第一段", ["x"]),
      page("主题/a.md", "A", "# A\n\n第二段", ["y"]),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].content).toBe("# A\n\n第一段\n\n第二段");
    expect(merged[0].tags).toEqual(["x", "y"]);
  });

  it("不同路径保持独立且顺序不变", () => {
    const merged = mergeIngestPages([
      page("主题/a.md", "A", "# A", []),
      page("主题/b.md", "B", "# B", []),
      page("主题/a.md", "A", "# A\n\n补充", []),
    ]);
    expect(merged.map((item) => item.path)).toEqual(["主题/a.md", "主题/b.md"]);
    expect(merged[0].content).toBe("# A\n\n补充");
  });
});
