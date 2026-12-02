import { describe, expect, it } from "vitest";
import { isAbsoluteFolder, sanitizeFileName, splitName, withExtension } from "../src/core/save";

describe("保存路径工具", () => {
  it("withExtension 只在缺少扩展名时补，且大小写不敏感", () => {
    expect(withExtension("笔记", ".docx")).toBe("笔记.docx");
    expect(withExtension("笔记.docx", ".docx")).toBe("笔记.docx");
    expect(withExtension("笔记.DOCX", ".docx")).toBe("笔记.DOCX");
  });

  it("splitName 拆出主名与扩展名", () => {
    expect(splitName("a.b.docx")).toEqual({ base: "a.b", ext: ".docx" });
    expect(splitName("无扩展名")).toEqual({ base: "无扩展名", ext: "" });
    expect(splitName(".hidden")).toEqual({ base: ".hidden", ext: "" });
  });

  it("sanitizeFileName 替换非法字符并兜底", () => {
    expect(sanitizeFileName('a/b\\c:d*e?f"g<h>i|j')).toBe("a_b_c_d_e_f_g_h_i_j");
    expect(sanitizeFileName("   ")).toBe("未命名");
  });

  it("isAbsoluteFolder 识别 Windows 盘符与 UNC 路径", () => {
    expect(isAbsoluteFolder("C:\\Users\\me\\导出")).toBe(true);
    expect(isAbsoluteFolder("d:/docs/out")).toBe(true);
    expect(isAbsoluteFolder("\\\\server\\share\\out")).toBe(true);
  });

  it("isAbsoluteFolder 识别常见 Unix 绝对路径", () => {
    expect(isAbsoluteFolder("/Users/me/Documents")).toBe(true);
    expect(isAbsoluteFolder("/home/me/out")).toBe(true);
    expect(isAbsoluteFolder("/tmp/out")).toBe(true);
  });

  it("isAbsoluteFolder 不把 Vault 相对路径误判为磁盘根路径", () => {
    expect(isAbsoluteFolder("/导出/DOCX")).toBe(false);
    expect(isAbsoluteFolder("导出/DOCX")).toBe(false);
    expect(isAbsoluteFolder("./导出")).toBe(false);
    expect(isAbsoluteFolder("")).toBe(false);
  });
});
