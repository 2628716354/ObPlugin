import { describe, expect, it } from "vitest";
import {
  hasMetadata,
  injectPdfMetadata,
  metadataFromFrontmatter,
  pdfDateString,
  pdfTextString,
} from "../src/features/export/pdf/metadata";

/** 造一个最小但结构合法的经典 xref PDF（ASCII，字符数即字节数） */
function makePdf(objects: string[], extraTrailer = ""): string {
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });

  const xrefOffset = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${extraTrailer} >>\n`;
  body += `startxref\n${xrefOffset}\n%%EOF\n`;
  return body;
}

function encode(text: string): Uint8Array {
  return new Uint8Array([...text].map((char) => char.charCodeAt(0)));
}

function decode(bytes: Uint8Array): string {
  return [...bytes].map((byte) => String.fromCharCode(byte)).join("");
}

const SIMPLE_PDF = makePdf(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [] /Count 0 >>"]);

/** 取最后一处 startxref 的偏移 */
function lastXrefOffset(text: string): number {
  const match = /startxref\s+(\d+)\s*%%EOF\s*$/.exec(text);
  return Number(match?.[1]);
}

describe("PDF 文档属性：front matter 映射", () => {
  it("收集 title / author / subject / keywords", () => {
    expect(
      metadataFromFrontmatter({
        title: "潮汐笔记",
        author: "张三",
        subject: "海洋",
        keywords: "潮汐, 月亮",
      }),
    ).toEqual({ title: "潮汐笔记", author: "张三", subject: "海洋", keywords: "潮汐, 月亮" });
  });

  it("authors / description / tags 作为兜底，tags 去掉 # 前缀", () => {
    expect(
      metadataFromFrontmatter({
        authors: ["张三", "李四"],
        description: "一句话摘要",
        tags: ["#海洋", "#物理"],
      }),
    ).toEqual({
      author: "张三, 李四",
      subject: "一句话摘要",
      keywords: "海洋, 物理",
    });
  });

  it("没有可用字段时返回空对象（不触发文件改写）", () => {
    for (const raw of [undefined, null, {}, [], "text", { title: "  " }]) {
      expect(hasMetadata(metadataFromFrontmatter(raw))).toBe(false);
    }
  });
});

describe("PDF 文档属性：字符串编码", () => {
  it("纯 ASCII 用字面量串并转义括号与反斜杠", () => {
    expect(pdfTextString("Plain 123")).toBe("(Plain 123)");
    expect(pdfTextString("a(b)c\\d")).toBe("(a\\(b\\)c\\\\d)");
  });

  it("非 ASCII 用带 BOM 的 UTF-16BE 十六进制串", () => {
    expect(pdfTextString("潮")).toBe("<FEFF6F6E>");
    expect(pdfTextString("A潮")).toBe("<FEFF00416F6E>");
  });

  it("日期串是带时区的 PDF 格式", () => {
    expect(pdfDateString(new Date(2026, 0, 2, 3, 4, 5))).toMatch(
      /^D:20260102030405[+-]\d{2}'\d{2}'$/,
    );
  });
});

describe("PDF 文档属性：增量写入", () => {
  const metadata = { title: "潮汐", author: "张三", keywords: "海洋" };

  it("追加 /Info 与带 /Prev 的 xref，原字节保持不变", () => {
    const original = encode(SIMPLE_PDF);
    const output = injectPdfMetadata(original, metadata, new Date(2026, 0, 2, 3, 4, 5));
    const text = decode(output);

    expect(text.startsWith(SIMPLE_PDF)).toBe(true);
    expect(text).toContain("/Size 4");
    expect(text).toContain("/Info 3 0 R");
    expect(text).toContain(`/Prev ${lastXrefOffset(SIMPLE_PDF)}`);
    expect(text).toContain("/Title <FEFF6F6E6C50>");
    expect(text).toContain("/Author <FEFF5F204E09>");
  });

  it("新 xref 指向真实的对象偏移，条目行仍是 20 字节", () => {
    const output = injectPdfMetadata(encode(SIMPLE_PDF), metadata);
    const text = decode(output);

    const xrefOffset = lastXrefOffset(text);
    expect(text.startsWith("xref", xrefOffset)).toBe(true);

    const objectOffset = Number(/(\d{10}) 00000 n/.exec(text.slice(xrefOffset))?.[1]);
    expect(text.startsWith("3 0 obj", objectOffset)).toBe(true);
    // 条目行 19 字节 + 换行 = 规范要求的 20 字节
    const entry = text.slice(xrefOffset).split("\n")[2];
    expect(entry.length + 1).toBe(20);
  });

  it("没有元数据、不是 PDF 或长度过短时原样返回", () => {
    const original = encode(SIMPLE_PDF);
    expect(injectPdfMetadata(original, {})).toBe(original);
    expect(injectPdfMetadata(encode("not a pdf at all"), metadata)).toEqual(
      encode("not a pdf at all"),
    );
    expect(injectPdfMetadata(encode("%PDF-"), metadata)).toEqual(encode("%PDF-"));
  });

  it("结构不认识时原样返回（不交付打不开的 PDF）", () => {
    const cases = [
      // startxref 指向的位置不是 xref
      SIMPLE_PDF.replace(/startxref\n\d+/, "startxref\n10"),
      // 缺 /Root
      makePdf(["<< /Type /Catalog >>"]).replace("/Root 1 0 R", ""),
      // 加密文档
      makePdf(["<< /Type /Catalog >>"], " /Encrypt 9 0 R"),
      // 完全没有 startxref
      "%PDF-1.4\n1 0 obj\n<< >>\nendobj\n",
    ];

    for (const raw of cases) {
      const bytes = encode(raw);
      expect(injectPdfMetadata(bytes, metadata)).toBe(bytes);
    }
  });
});
