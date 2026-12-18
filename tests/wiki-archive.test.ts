import { describe, expect, it } from "vitest";
import {
  ARCHIVE_PROMPT,
  archiveFileName,
  buildArchiveTranscript,
  renderArchiveNote,
} from "../src/features/wiki/logic/archive";

describe("会话归档", () => {
  it("文件名包含标题 slug 与只到天的时间戳，重名时追加序号", () => {
    const at = new Date(2026, 11, 3, 14, 5, 9).getTime();
    expect(archiveFileName("插件/对话: 总结", at)).toBe(
      "会话总结-插件-对话-总结-20261203.md",
    );
    expect(archiveFileName("插件/对话: 总结", at, 1)).toBe(
      "会话总结-插件-对话-总结-20261203-1.md",
    );
    expect(archiveFileName("插件/对话: 总结", at, 2)).toBe(
      "会话总结-插件-对话-总结-20261203-2.md",
    );
  });

  it("归档正文包含标题、元信息与总结", () => {
    const note = renderArchiveNote({
      title: "特性讨论",
      summary: "## 结论\n- 先做 A",
      at: new Date(2026, 11, 3, 9, 8).getTime(),
      messageCount: 6,
    });

    expect(note).toContain("# 会话总结：特性讨论");
    expect(note).toContain("归档时间：2026-12-03 09:08");
    expect(note).toContain("消息数：6");
    expect(note).toContain("## 结论");
  });

  it("对话记录跳过系统消息与空内容", () => {
    const transcript = buildArchiveTranscript([
      { role: "system", content: "系统提示" },
      { role: "user", content: "  问题  " },
      { role: "assistant", content: "" },
      { role: "assistant", content: "回答" },
    ]);

    expect(transcript).toBe("### 用户\n问题\n\n### 助手\n回答");
    expect(ARCHIVE_PROMPT).toContain("对话记录：");
  });
});
