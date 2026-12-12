import { describe, expect, it } from "vitest";
import {
  decodeDropFiles,
  decodeFileNameW,
  fileNameOf,
  fileUrlToPath,
  folderOfVaultPath,
  isPathWithin,
  joinVaultPath,
  nextAvailableName,
  normalizeVaultPath,
  parseUriList,
  samePath,
  splitName,
} from "../src/features/file-ops/paths";

/** 把字符串编码成 UTF-16LE（模拟 Windows 剪贴板的 FileNameW） */
function utf16le(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    bytes[i * 2] = code & 0xff;
    bytes[i * 2 + 1] = code >> 8;
  }
  return bytes;
}

describe("文件名拆分与重名避让", () => {
  it("拆出主名与扩展名，无扩展名时 ext 为空", () => {
    expect(splitName("笔记.md")).toEqual({ base: "笔记", ext: ".md" });
    expect(splitName("a.b.pdf")).toEqual({ base: "a.b", ext: ".pdf" });
    expect(splitName("README")).toEqual({ base: "README", ext: "" });
    expect(splitName(".gitignore")).toEqual({ base: ".gitignore", ext: "" });
  });

  it("重名时依次加 (1)、(2)", () => {
    expect(nextAvailableName(new Set(), "a.md")).toBe("a.md");
    expect(nextAvailableName(new Set(["a.md"]), "a.md")).toBe("a (1).md");
    expect(nextAvailableName(new Set(["a.md", "a (1).md"]), "a.md")).toBe("a (2).md");
    expect(nextAvailableName(new Set(["无扩展"]), "无扩展")).toBe("无扩展 (1)");
  });

  it("大小写不敏感时把 A.md 与 a.md 视为冲突", () => {
    expect(nextAvailableName(new Set(["A.md"]), "a.md", true)).toBe("a (1).md");
    expect(nextAvailableName(new Set(["A.md"]), "a.md", false)).toBe("a.md");
  });
});

describe("Vault 路径拼接", () => {
  it("统一分隔符并去掉首尾斜杠", () => {
    expect(normalizeVaultPath("\\导出\\DOCX\\")).toBe("导出/DOCX");
    expect(normalizeVaultPath("/")).toBe("");
  });

  it("取目录与拼接", () => {
    expect(folderOfVaultPath("a/b/c.md")).toBe("a/b");
    expect(folderOfVaultPath("c.md")).toBe("");
    expect(joinVaultPath("", "c.md")).toBe("c.md");
    expect(joinVaultPath("a/b", "c.md")).toBe("a/b/c.md");
  });

  it("从绝对路径取文件名，兼容两种分隔符", () => {
    expect(fileNameOf("D:\\导出\\笔记.pdf")).toBe("笔记.pdf");
    expect(fileNameOf("/Users/me/笔记.pdf")).toBe("笔记.pdf");
  });
});

describe("剪贴板格式解析", () => {
  it("FileNameW：多个路径以 \\0 分隔、结尾双 \\0", () => {
    const bytes = utf16le("C:\\a\\1.pdf\u0000C:\\b\\2.docx\u0000\u0000");
    expect(decodeFileNameW(bytes)).toEqual(["C:\\a\\1.pdf", "C:\\b\\2.docx"]);
    expect(decodeFileNameW(new Uint8Array())).toEqual([]);
  });

  it("CF_HDROP：DROPFILES 头 + 宽字符路径列表", () => {
    const list = utf16le("C:\\a\\1.pdf\u0000C:\\b\\2.docx\u0000\u0000");
    const buffer = new Uint8Array(20 + list.length);
    const view = new DataView(buffer.buffer);
    view.setUint32(0, 20, true);
    view.setInt32(16, 1, true);
    buffer.set(list, 20);
    expect(decodeDropFiles(buffer)).toEqual(["C:\\a\\1.pdf", "C:\\b\\2.docx"]);
    expect(decodeDropFiles(new Uint8Array([1, 2]))).toEqual([]);
  });

  it("file:// URL 转本地路径（Windows 盘符 / Unix / UNC）", () => {    expect(fileUrlToPath("file:///C:/Users/me/a.pdf")).toBe("C:/Users/me/a.pdf");
    expect(fileUrlToPath("file:///Users/me/a%20b.pdf")).toBe("/Users/me/a b.pdf");
    expect(fileUrlToPath("file://server/share/a.pdf")).toBe("\\\\server\\share\\a.pdf");
    expect(fileUrlToPath("https://example.com/a.pdf")).toBeNull();
  });

  it("text/uri-list 忽略注释与空行", () => {
    const text = "# comment\r\nfile:///C:/a.pdf\r\n\r\nfile:///C:/b.docx";
    expect(parseUriList(text)).toEqual(["C:/a.pdf", "C:/b.docx"]);
  });
});

describe("路径包含关系", () => {
  it("判断是否在 Vault 目录内", () => {
    expect(isPathWithin("D:/Vault", "D:/Vault/a.pdf")).toBe(true);
    expect(isPathWithin("D:/Vault", "D:/Vault/a/b.pdf")).toBe(true);
    expect(isPathWithin("D:/Vault", "D:/Vault2/a.pdf")).toBe(false);
    expect(isPathWithin("", "D:/Vault/a.pdf")).toBe(false);
    expect(isPathWithin("D:/Vault/", "D:/Vault/a.pdf", true)).toBe(true);
  });

  it("平台大小写规则不同", () => {
    expect(samePath("C:/A/b.pdf", "c:/a/B.pdf", true)).toBe(true);
    expect(samePath("C:/A/b.pdf", "c:/a/B.pdf", false)).toBe(false);
  });
});
