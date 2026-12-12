import { describe, expect, it } from "vitest";
import { errorMessage } from "../src/core/errors";
import {
  formatCompactDate,
  formatDate,
  formatDateTime,
  formatMonth,
  formatStamp,
} from "../src/core/time";
import { folderChain, parentFolderChain } from "../src/core/vault-fs";
import { escapeAttr, settingRow } from "../src/core/settings/setting-row";

describe("core/errors", () => {
  it("Error 取 message，其它值转字符串", () => {
    expect(errorMessage(new Error("炸了"))).toBe("炸了");
    expect(errorMessage("文本")).toBe("文本");
    expect(errorMessage(42)).toBe("42");
  });
});

describe("core/time", () => {
  const at = new Date(2026, 11, 8, 9, 5, 7).getTime();

  it("按固定格式输出，分钟/秒补零", () => {
    expect(formatDateTime(at)).toBe("2026-12-08 09:05");
    expect(formatDate(at)).toBe("2026-12-08");
    expect(formatMonth(at)).toBe("2026-12");
    expect(formatCompactDate(at)).toBe("20261208");
    expect(formatStamp(at)).toBe("20261208-090507");
  });

  it("非法时间返回空串，不产出 NaN 文件名", () => {
    expect(formatDateTime(Number.NaN)).toBe("");
    expect(formatStamp(Number.NaN)).toBe("");
  });
});

describe("core/vault-fs", () => {
  it("目录逐级展开，忽略空段与反斜杠", () => {
    expect(folderChain("导出\\DOCX/2026")).toEqual(["导出", "导出/DOCX", "导出/DOCX/2026"]);
    expect(folderChain("")).toEqual([]);
  });

  it("文件路径只取所在目录", () => {
    expect(parentFolderChain("AWiki/wiki/ai/agent.md")).toEqual([
      "AWiki",
      "AWiki/wiki",
      "AWiki/wiki/ai",
    ]);
    expect(parentFolderChain("note.md")).toEqual([]);
  });
});

describe("core/settings/setting-row", () => {
  it("标题 + 说明 + 控件，说明按行渲染", () => {
    const html = settingRow({
      title: "默认目录",
      tip: ["第一行", "第二行"],
      control: '<input class="obplugin-input" />',
    });
    expect(html).toContain('class="obplugin-row-title">默认目录');
    expect(html).toContain('data-tip="1. 第一行\n2. 第二行"');
    expect(html).toContain('class="obplugin-input"');
    expect(html).not.toContain("obplugin-field--row");
  });

  it("inline 同一行、note 追加在控件下方、无 tip 不渲染 ?", () => {
    const html = settingRow({ title: "同名文件", inline: true, control: "<select></select>" });
    expect(html).toContain("obplugin-field obplugin-field--row");
    expect(html).not.toContain("obplugin-help");

    const withNote = settingRow({
      title: "根目录",
      control: "<input />",
      note: "留空 = 库根",
    });
    expect(withNote).toContain('<div class="obplugin-card-desc">留空 = 库根</div>');
  });

  it("说明里的引号与 & 会被转义，不会破坏属性", () => {
    expect(escapeAttr('a"b&c<d')).toBe("a&quot;b&amp;c&lt;d");
    expect(settingRow({ title: "x", tip: '含"引号"', control: "" })).toContain("&quot;引号&quot;");
  });
});
