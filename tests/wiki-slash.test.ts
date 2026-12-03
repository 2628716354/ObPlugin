import { describe, expect, it } from "vitest";
import {
  parseSlashCommand,
  SLASH_COMMANDS,
  SLASH_HELP,
} from "../src/features/wiki/logic/slash";

describe("Wiki 斜杠命令", () => {
  it("解析已知命令与参数", () => {
    expect(parseSlashCommand("/init")).toEqual({ name: "init", arg: "" });
    expect(parseSlashCommand("/QUERY 苹果是什么")).toEqual({
      name: "query",
      arg: "苹果是什么",
    });
    expect(parseSlashCommand("/ingest [[笔记]]")).toEqual({
      name: "ingest",
      arg: "[[笔记]]",
    });
    expect(parseSlashCommand("/lint")).toEqual({ name: "lint", arg: "" });
    expect(parseSlashCommand("/tag rename 旧 新")).toEqual({
      name: "tag",
      arg: "rename 旧 新",
    });
  });

  it("未知命令与普通文本返回 null", () => {
    expect(parseSlashCommand("/unknown x")).toBeNull();
    expect(parseSlashCommand("你好")).toBeNull();
    expect(parseSlashCommand("/")).toBeNull();
  });

  it("帮助文本列出全部命令", () => {
    for (const command of ["/init", "/ingest", "/query", "/lint", "/tag", "/help"]) {
      expect(SLASH_HELP).toContain(command);
    }
  });

  it("命令元数据可用于输入提示", () => {
    expect(SLASH_COMMANDS.map((command) => command.name)).toEqual([
      "init",
      "ingest",
      "query",
      "lint",
      "tag",
      "help",
    ]);
    for (const command of SLASH_COMMANDS) {
      expect(command.usage.startsWith(`/${command.name}`)).toBe(true);
      expect(command.description.length).toBeGreaterThan(0);
    }
  });
});
