import { Packer } from "docx";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { buildDocument } from "../src/docx/builder";
import {
  BULLET_REFERENCE,
  DOCX_NUMBERING,
  ORDERED_REFERENCE,
  listNumbering,
} from "../src/docx/list";
import type { ImageResolver } from "../src/images/resolve";
import { parseMarkdown } from "../src/markdown/parse";
import { listItemText, type ListItemMarker } from "../src/render/walk";

/** 这些用例不涉及图片，解析阶段统一当作「找不到」 */
const noImageResolver = {
  resolve: async () => ({ error: "测试环境无图片" }),
} as unknown as ImageResolver;

function marker(overrides: Partial<ListItemMarker> = {}): ListItemMarker {
  return { kind: "ordered", level: 0, start: 1, index: 1, listId: 1, ...overrides };
}

/** 走完整链路生成 docx，再把 zip 里关心的 XML 取出来 */
async function packDocx(markdown: string) {
  const { doc } = await buildDocument(parseMarkdown(markdown), noImageResolver, "测试");
  const files = unzipSync(new Uint8Array(await Packer.toBuffer(doc)));
  return {
    numbering: strFromU8(files["word/numbering.xml"] ?? new Uint8Array()),
    document: strFromU8(files["word/document.xml"] ?? new Uint8Array()),
    styles: strFromU8(files["word/styles.xml"] ?? new Uint8Array()),
  };
}

/** document.xml 里所有段落的 numId（含重复） */
function numIds(xml: string): string[] {
  return [...xml.matchAll(/<w:numId w:val="(\d+)"\/>/g)].map((match) => match[1]);
}

describe("DOCX 编号配置", () => {
  it("无序 / 有序各一套，各覆盖 0~8 级", () => {
    expect(DOCX_NUMBERING.config.map((item) => item.reference)).toEqual([
      BULLET_REFERENCE,
      ORDERED_REFERENCE,
    ]);
    for (const item of DOCX_NUMBERING.config) {
      expect(item.levels.map((level) => level.level)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    }
  });

  it("有序用 DECIMAL、无序用 BULLET，序号模板按级递增", () => {
    const ordered = DOCX_NUMBERING.config.find((item) => item.reference === ORDERED_REFERENCE);
    const bullet = DOCX_NUMBERING.config.find((item) => item.reference === BULLET_REFERENCE);

    expect(ordered?.levels.every((level) => level.format === "decimal")).toBe(true);
    expect(bullet?.levels.every((level) => level.format === "bullet")).toBe(true);
    expect(ordered?.levels[0].text).toBe("%1.");
    expect(ordered?.levels[5].text).toBe("%6.");
  });
});

describe("listNumbering 映射", () => {
  it("有序列表从 1 开始时共用引用名，靠 instance 区分列表", () => {
    expect(listNumbering(marker({ listId: 4 }))).toEqual({
      reference: ORDERED_REFERENCE,
      level: 0,
      instance: 4,
    });
  });

  it("无序列表走 BULLET 引用", () => {
    expect(listNumbering(marker({ kind: "bullet" }))).toEqual({
      reference: BULLET_REFERENCE,
      level: 0,
      instance: 1,
    });
  });

  it("起始值不是 1 时内联单独定义，并把 start 落到目标级", () => {
    const result = listNumbering(marker({ start: 3, index: 3, level: 2 }));
    expect(result?.level).toBe(2);
    expect(typeof result?.reference).toBe("object");
    if (!result || typeof result.reference !== "object") return;

    expect(result.reference.reference).toContain("start3");
    expect(result.reference.levels[2].start).toBe(3);
    // 其它层级不受影响
    expect(result.reference.levels[0].start).toBeUndefined();
  });

  it("任务列表不走编号，交给 ☑/☐ 文本前缀", () => {
    expect(listNumbering(marker({ kind: "task", checked: true }))).toBeNull();
  });

  it("层级越界收敛到 0~8", () => {
    expect(listNumbering(marker({ level: 99 }))?.level).toBe(8);
    expect(listNumbering(marker({ level: -3 }))?.level).toBe(0);
  });
});

describe("listItemText", () => {
  it("按种类给出文本前缀", () => {
    expect(listItemText(marker({ index: 7 }))).toBe("7. ");
    expect(listItemText(marker({ kind: "bullet", level: 1 }))).toBe("◦ ");
    expect(listItemText(marker({ kind: "task", checked: true }))).toBe("☑ ");
    expect(listItemText(marker({ kind: "task", checked: false }))).toBe("☐ ");
  });
});

describe("DOCX 产物（真编号）", () => {
  it("有序与无序列表都写入 numbering.xml 和段落 numPr", async () => {
    const { numbering, document } = await packDocx("1. 一\n2. 二\n\n- a\n- b");

    expect(numbering).toContain('<w:numFmt w:val="decimal"');
    expect(numbering).toContain('<w:numFmt w:val="bullet"');
    expect(document).toContain("<w:numPr>");
    expect(document).toContain('<w:ilvl w:val="0"/>');
  });

  it("同一列表的各段共用一个 numId", async () => {
    const { document } = await packDocx("1. a\n2. b");
    expect(new Set(numIds(document)).size).toBe(1);
  });

  it("相邻的两个有序列表用不同 numId，不会接着编号", async () => {
    const { document } = await packDocx("1. a\n2. b\n\n中间段落\n\n1. c");
    expect(new Set(numIds(document)).size).toBe(2);
  });

  it("起始序号不是 1 时写入 w:start", async () => {
    const { numbering, document } = await packDocx("3. 三\n4. 四");
    expect(numbering).toContain('<w:start w:val="3"/>');
    expect(numIds(document).length).toBeGreaterThan(0);
  });

  it("嵌套列表写入对应 ilvl", async () => {
    const { document } = await packDocx("- a\n  - b");
    expect(document).toContain('<w:ilvl w:val="1"/>');
  });

  it("列表段落带 ListParagraph 样式，且样式定义随文档写入", async () => {
    const { document, styles } = await packDocx("1. a");
    expect(document).toContain('w:val="ListParagraph"');
    expect(styles).toContain('w:styleId="ListParagraph"');
  });

  it("任务列表保留 ☑/☐ 文本，不占用编号", async () => {
    const { document } = await packDocx("- [x] 完成\n- [ ] 未完成");
    expect(document).toContain("☑");
    expect(document).toContain("☐");
    expect(document).not.toContain("<w:numPr>");
  });
});
