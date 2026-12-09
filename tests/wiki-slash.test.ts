import { describe, expect, it } from "vitest";
import {
  defaultSlashCommandPrefs,
  normalizeSlashCommandPrefs,
  parseSlashCommand,
  prefsFromRows,
  slashCommandSummary,
  SLASH_COMMANDS,
  visibleSlashCommands,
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
    expect(parseSlashCommand("/explore")).toEqual({ name: "explore", arg: "" });
    expect(parseSlashCommand("/explore 量子纠缠")).toEqual({
      name: "explore",
      arg: "量子纠缠",
    });
  });

  it("未知命令与普通文本返回 null", () => {
    expect(parseSlashCommand("/unknown x")).toBeNull();
    expect(parseSlashCommand("你好")).toBeNull();
    expect(parseSlashCommand("/")).toBeNull();
  });

  it("命令元数据可用于输入提示", () => {
    expect(SLASH_COMMANDS.map((command) => command.name)).toEqual([
      "ingest",
      "explore",
      "query",
      "lint",
      "init",
    ]);
    for (const command of SLASH_COMMANDS) {
      expect(command.usage.startsWith(`/${command.name}`)).toBe(true);
      expect(command.description.length).toBeGreaterThan(0);
    }
  });
});

describe("斜杠命令显示偏好", () => {
  it("默认全部显示且按默认顺序", () => {
    const prefs = defaultSlashCommandPrefs();
    expect(prefs.hidden).toEqual([]);
    expect(visibleSlashCommands(prefs).map((command) => command.name)).toEqual([
      "ingest",
      "explore",
      "query",
      "lint",
      "init",
    ]);
    expect(slashCommandSummary(prefs)).toBe("全部显示");
  });

  it("按自定义顺序返回可见命令，隐藏项不出现在补全里", () => {
    const prefs = normalizeSlashCommandPrefs({
      hidden: ["lint"],
      order: ["explore", "init", "lint", "query", "ingest"],
    });
    expect(visibleSlashCommands(prefs).map((command) => command.name)).toEqual([
      "explore",
      "init",
      "query",
      "ingest",
    ]);
    expect(slashCommandSummary(prefs)).toBe("显示 4 / 5");
    // 隐藏只影响补全，不影响手动输入
    expect(parseSlashCommand("/lint")).toEqual({ name: "lint", arg: "" });
  });

  it("非法与缺失项被规整：未知命令丢弃、去重、漏掉的补齐", () => {
    const prefs = normalizeSlashCommandPrefs({
      hidden: ["unknown", "QUERY", "query", 42],
      order: ["init", "init", "bad", "QUERY"],
    });
    expect(prefs.hidden).toEqual(["query"]);
    expect(prefs.order).toEqual(["init", "query", "ingest", "explore", "lint"]);
    expect(normalizeSlashCommandPrefs(null)).toEqual(defaultSlashCommandPrefs());
  });

  it("关闭弹窗时按界面顺序与显隐生成偏好（关闭即保存）", () => {
    const prefs = prefsFromRows([
      { name: "lint", visible: true },
      { name: "query", visible: false },
      { name: "ingest", visible: true },
      { name: "explore", visible: true },
      { name: "init", visible: true },
    ]);
    expect(prefs.order).toEqual(["lint", "query", "ingest", "explore", "init"]);
    expect(prefs.hidden).toEqual(["query"]);
    // 全显示时 hidden 为空，顺序仍保留拖拽结果
    expect(prefsFromRows([
      { name: "init", visible: true },
      { name: "ingest", visible: true },
      { name: "query", visible: true },
      { name: "lint", visible: true },
      { name: "explore", visible: true },
    ])).toEqual({ hidden: [], order: ["init", "ingest", "query", "lint", "explore"] });
  });

  it("把从未改过顺序的旧默认配置迁到新默认，用户自定义顺序保持不变", () => {
    const migrated = normalizeSlashCommandPrefs({
      hidden: [],
      order: ["ingest", "query", "lint", "explore", "init"],
    });
    expect(migrated.order).toEqual(["ingest", "explore", "query", "lint", "init"]);

    const custom = normalizeSlashCommandPrefs({
      hidden: [],
      order: ["lint", "ingest", "query", "explore", "init"],
    });
    expect(custom.order).toEqual(["lint", "ingest", "query", "explore", "init"]);
  });
});
