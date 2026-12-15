import { describe, expect, it } from "vitest";
import { stringArray, uniqueStrings } from "../src/core/array";
import { randomId } from "../src/core/id";
import { asRecord, isRecord } from "../src/core/object";
import { fileExtension, safeDecodeUri } from "../src/core/paths";
import { switchRow } from "../src/core/settings/setting-row";
import { vaultBasePath } from "../src/core/vault-fs";
import { rewriteTextNodes } from "../src/features/export/markdown/tree";

describe("core/object", () => {
  it("只认普通对象，数组与 null 不算", () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord("x")).toBe(false);
    expect(asRecord({ a: 1 })).toEqual({ a: 1 });
    expect(asRecord("x")).toEqual({});
  });
});

describe("core/array", () => {
  it("只保留字符串元素，非数组返回空数组", () => {
    expect(stringArray(["a", 1, null, "b"])).toEqual(["a", "b"]);
    expect(stringArray("a")).toEqual([]);
    expect(stringArray(undefined)).toEqual([]);
  });

  it("去重去空并保持首次出现顺序", () => {
    expect(uniqueStrings(["b", "a", "", "b", "a", "c"])).toEqual(["b", "a", "c"]);
  });
});

describe("core/id", () => {
  it("生成只含小写字母数字的短 id", () => {
    const id = randomId();
    expect(id).toMatch(/^[0-9a-z]{7,}$/);
    expect(randomId()).not.toBe("");
  });
});

describe("core/paths", () => {
  it("非法 URI 编码原样返回，合法编码解码", () => {
    expect(safeDecodeUri("%E4%B8%AD%E6%96%87.md")).toBe("中文.md");
    expect(safeDecodeUri("100%")).toBe("100%");
    expect(safeDecodeUri("plain.md")).toBe("plain.md");
  });

  it("取小写扩展名，点开头与无扩展名返回空串", () => {
    expect(fileExtension("资料/报告.DOCX")).toBe("docx");
    expect(fileExtension("资料\\报告.PDF")).toBe("pdf");
    expect(fileExtension("a.b/文件")).toBe("");
    expect(fileExtension(".gitignore")).toBe("");
    expect(fileExtension("README")).toBe("");
  });
});

describe("core/vault-fs", () => {
  it("移动端 / 无 getBasePath 返回空串，桌面端取适配器路径", () => {
    const mobile = { vault: { adapter: {} } } as never;
    const desktop = { vault: { adapter: { getBasePath: () => "D:/Vault" } } } as never;
    expect(vaultBasePath(mobile)).toBe("");
    expect(vaultBasePath(desktop)).toBe("D:/Vault");
  });
});

describe("core/settings/setting-row switchRow", () => {
  it("生成 inline 开关行并转义属性", () => {
    const html = switchRow({
      title: "只展开当前标题",
      tip: ["第一条", "第二条"],
      model: "floatingTocCurrentPathOnly",
      change: "persistFloatingToc",
      note: "补充说明",
    });
    expect(html).toContain("obplugin-field--row");
    expect(html).toContain('x-model="floatingTocCurrentPathOnly"');
    expect(html).toContain('x-on:change="persistFloatingToc"');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("obplugin-card-desc");
  });
});

describe("features/export/markdown/tree", () => {
  it("递归切分 text 节点，children 原样保留其它节点", () => {
    const textNode = { type: "text", value: "a [[b]] c" };
    const strongNode = { type: "strong", children: [{ type: "text", value: "x [[y]]" }] };
    const tree = { children: [textNode, strongNode] };
    rewriteTextNodes(tree, (value) => {
      if (!value.includes("[[")) return null;
      return value.split(/(\[\[.*?\]\])/).filter(Boolean).map((part) =>
        part.startsWith("[[") ? { type: "wiki", value: part } : { type: "text", value: part },
      );
    });
    expect(tree.children).toEqual([
      { type: "text", value: "a " },
      { type: "wiki", value: "[[b]]" },
      { type: "text", value: " c" },
      strongNode,
    ]);
    expect((tree.children[3] as { children: unknown[] }).children).toEqual([
      { type: "text", value: "x " },
      { type: "wiki", value: "[[y]]" },
    ]);
  });
});
