import { describe, expect, it } from "vitest";
import {
  capabilityEntryId,
  capabilityKey,
  capabilitySummary,
  isCapabilityHidden,
  normalizeCapabilities,
  normalizeCapabilityPref,
  resolveCapabilityIcon,
  resolveCapabilityLabel,
  type CapabilityPrefs,
} from "../src/core/capabilities";
import { CapabilityRegistry } from "../src/core/capability-registry";
import type { FileMenuContribution } from "../src/core/host/menu";
import {
  displayIconName,
  filterIconChoices,
  normalizeIconChoices,
} from "../src/core/icons";

/** 极简功能区元素替身：只关心 remove() 是否被调用 */
class FakeEl {
  removed = false;
  remove(): void {
    this.removed = true;
  }
}

/** 宿主替身：记录命令与图标的挂载状态，并复刻 Obsidian 的前缀行为 */
class FakeHost {
  readonly commands = new Map<string, { id: string; name: string }>();
  readonly ribbons: { icon: string; title: string; el: FakeEl }[] = [];

  addCommand(command: { id: string; name: string }): { id: string; name: string } {
    // 与 Obsidian 真实实现一致：**就地**给 id / name 加前缀，再按完整 id 存
    command.id = `obplugin:${command.id}`;
    command.name = `★ ObPlugin: ${command.name}`;
    this.commands.set(command.id, command);
    return command;
  }

  removeCommand(id: string): void {
    // 只接受未加前缀的 id（加过前缀的会删掉一个不存在的命令）
    this.commands.delete(`obplugin:${id}`);
  }

  /** 当前挂载的命令名（去掉插件名前缀），用来断言没有重复前缀 / 重复行 */
  names(): string[] {
    return [...this.commands.values()].map((command) =>
      command.name.replace("★ ObPlugin: ", ""),
    );
  }

  addRibbonIcon(icon: string, title: string): HTMLElement {
    const el = new FakeEl();
    this.ribbons.push({ icon, title, el });
    return el as unknown as HTMLElement;
  }

  /** 右键菜单贡献点：记录传给宿主的求值函数 */
  readonly menus: {
    featureId: string;
    id: string;
    title: () => string;
    icon: () => string;
    match: FileMenuContribution["match"];
  }[] = [];

  addMenuItem(featureId: string, contribution: FileMenuContribution): () => void {
    this.menus.push({
      featureId,
      id: contribution.id,
      title: () =>
        typeof contribution.title === "function" ? contribution.title() : contribution.title,
      icon: () =>
        typeof contribution.icon === "function"
          ? contribution.icon()
          : (contribution.icon ?? ""),
      match: contribution.match,
    });
    return () => undefined;
  }
}

function makeRegistry(prefs: CapabilityPrefs) {
  const host = new FakeHost();
  const registry = new CapabilityRegistry(
    host,
    () => prefs,
    () => new FakeEl() as unknown as HTMLElement,
  );
  return { host, registry, prefs };
}

describe("能力偏好 · 纯逻辑", () => {
  it("命令用命令 id、图标用默认标题做 key", () => {
    expect(capabilityKey("command", " open-llm-chat ")).toBe("command:open-llm-chat");
    expect(capabilityKey("ribbon", "LLM 对话")).toBe("ribbon:LLM 对话");
    expect(capabilityEntryId("wiki", "ribbon:LLM 对话")).toBe("wiki::ribbon:LLM 对话");
  });

  it("只保留有意义的覆盖项，空串当作没设", () => {
    expect(normalizeCapabilityPref({ hidden: true, label: "  ", icon: "" })).toEqual({
      hidden: true,
    });
    expect(normalizeCapabilityPref({ hidden: false, label: " 取名 ", icon: "palette" })).toEqual({
      label: "取名",
      icon: "palette",
    });
    expect(normalizeCapabilityPref("坏数据")).toEqual({});
  });

  it("整体规整：丢掉坏数据、空条目与空功能", () => {
    const prefs = normalizeCapabilities({
      wiki: {
        "command:open-llm-chat": { hidden: true },
        "ribbon:LLM 对话": { icon: "message-circle" },
        "command:bad": {},
      },
      empty: { "command:x": {} },
      broken: "no",
    });
    expect(prefs).toEqual({
      wiki: {
        "command:open-llm-chat": { hidden: true },
        "ribbon:LLM 对话": { icon: "message-circle" },
      },
    });
    expect(normalizeCapabilities(null)).toEqual({});
  });

  it("改名 / 换图标留空时回到默认值", () => {
    expect(resolveCapabilityLabel({ label: "" }, "默认名")).toBe("默认名");
    expect(resolveCapabilityLabel({ label: "新名" }, "默认名")).toBe("新名");
    expect(resolveCapabilityIcon(undefined, "message-square")).toBe("message-square");
    expect(resolveCapabilityIcon({ icon: "palette" }, "message-square")).toBe("palette");
    expect(isCapabilityHidden({ hidden: true })).toBe(true);
    expect(isCapabilityHidden({})).toBe(false);
  });

  it("摘要文案带上隐藏数量", () => {
    expect(capabilitySummary([])).toBe("");
    expect(
      capabilitySummary([
        { kind: "command", hidden: false },
        { kind: "command", hidden: true },
        { kind: "ribbon", hidden: false },
      ]),
    ).toBe("命令 2 · 图标 1（隐藏 1）");
  });
});

describe("图标选择器 · 纯逻辑", () => {
  it("按展示名去重，保留 Obsidian 给出的顺序", () => {
    expect(normalizeIconChoices(["lucide-message-square", "message-square", " file ", ""])).toEqual([
      { id: "lucide-message-square", name: "message-square" },
      { id: "file", name: "file" },
    ]);
    expect(displayIconName("lucide-palette")).toBe("palette");
    expect(displayIconName("palette")).toBe("palette");
  });

  it("关键词按空格分词全部命中，大小写不敏感，可限制条数", () => {
    const choices = normalizeIconChoices([
      "message-square",
      "message-circle",
      "file-text",
      "palette",
    ]);
    expect(filterIconChoices(choices, "MESSAGE").map((item) => item.name)).toEqual([
      "message-square",
      "message-circle",
    ]);
    expect(filterIconChoices(choices, "message square").map((item) => item.name)).toEqual([
      "message-square",
    ]);
    expect(filterIconChoices(choices, "").length).toBe(4);
    expect(filterIconChoices(choices, "", 2).length).toBe(2);
    expect(filterIconChoices(choices, "不存在的图标")).toEqual([]);
  });
});

describe("能力登记表 · 挂载与撤销", () => {
  it("默认值下命令与图标都会挂载", () => {
    const { host, registry } = makeRegistry({});
    registry.addCommand("export", { id: "a", name: "命令 A" });
    registry.addRibbonIcon("export", "message-square", "LLM 对话", () => undefined);

    expect(host.names()).toEqual(["命令 A"]);
    expect(host.ribbons).toHaveLength(1);
    expect(registry.list("export")).toHaveLength(2);
  });

  it("隐藏后不挂载，恢复后重新挂上（命令 id 不变）", () => {
    const { host, registry, prefs } = makeRegistry({});
    registry.addCommand("wiki", { id: "open-llm-chat", name: "打开面板" });
    expect(host.names()).toEqual(["打开面板"]);

    prefs.wiki = { "command:open-llm-chat": { hidden: true } };
    registry.apply("wiki", "command:open-llm-chat");
    expect(host.names()).toEqual([]);

    prefs.wiki = {};
    registry.apply("wiki", "command:open-llm-chat");
    expect(host.names()).toEqual(["打开面板"]);
  });

  it("反复隐藏 / 显示不会留下重复命令，名字也只加一层前缀", () => {
    const { host, registry, prefs } = makeRegistry({});
    registry.addCommand("vault-switch", { id: "vault-switch-picker", name: "快速切换仓库" });

    for (let round = 0; round < 3; round += 1) {
      prefs["vault-switch"] = { "command:vault-switch-picker": { hidden: true } };
      registry.apply("vault-switch", "command:vault-switch-picker");
      prefs["vault-switch"] = {};
      registry.apply("vault-switch", "command:vault-switch-picker");
    }

    expect(host.names()).toEqual(["快速切换仓库"]);
    expect([...host.commands.keys()]).toEqual(["obplugin:vault-switch-picker"]);
  });

  it("改名后再隐藏 / 显示，仍然按未加前缀的 id 撤销", () => {
    const { host, registry, prefs } = makeRegistry({});
    registry.addCommand("export", { id: "docx", name: "导出 DOCX" });

    prefs.export = { "command:docx": { label: "导出 Word" } };
    registry.apply("export", "command:docx");
    expect(host.names()).toEqual(["导出 Word"]);

    prefs.export = { "command:docx": { label: "导出 Word", hidden: true } };
    registry.apply("export", "command:docx");
    expect(host.names()).toEqual([]);
  });

  it("改名会按新名字重挂，隐藏时返回值仍是可 remove 的占位元素", () => {
    const { host, registry, prefs } = makeRegistry({
      wiki: { "ribbon:LLM 对话": { label: "知识库", icon: "palette", hidden: true } },
    });
    const el = registry.addRibbonIcon("wiki", "message-square", "LLM 对话", () => undefined);

    expect(host.ribbons).toHaveLength(0);
    expect(() => el.remove()).not.toThrow();

    prefs.wiki = { "ribbon:LLM 对话": { label: "知识库", icon: "palette" } };
    registry.apply("wiki", "ribbon:LLM 对话");
    expect(host.ribbons).toHaveLength(1);
    expect(host.ribbons[0].title).toBe("知识库");
    expect(host.ribbons[0].icon).toBe("palette");
  });

  it("同一功能里标题重复的图标各自独立成行", () => {
    const { registry } = makeRegistry({});
    registry.addRibbonIcon("wiki", "message-square", "LLM 对话", () => undefined);
    registry.addRibbonIcon("wiki", "message-square", "LLM 对话", () => undefined);

    const keys = registry.list("wiki").map((view) => view.key);
    expect(keys).toEqual(["ribbon:LLM 对话", "ribbon:LLM 对话#2"]);
  });

  it("恢复默认会把隐藏与改名一起清掉", () => {
    const { host, registry, prefs } = makeRegistry({
      export: { "command:docx": { hidden: true, label: "改名了" } },
    });
    registry.addCommand("export", { id: "docx", name: "导出 DOCX" });
    expect(host.names()).toEqual([]);

    delete prefs.export;
    registry.reset("export");
    expect(host.names()).toEqual(["导出 DOCX"]);
  });

  it("右键菜单项也是能力清单里的一行，改名 / 隐藏 / 换图标都实时生效", () => {
    const prefs: CapabilityPrefs = {};
    const { host, registry } = makeRegistry(prefs);
    registry.addMenuItem("any-to-md", {
      id: "any-to-md",
      title: "AnyToMd：转换为 Markdown",
      icon: "file-text",
      match: () => true,
      run: () => undefined,
    });

    const view = registry.list("any-to-md")[0];
    expect(view.kind).toBe("menu");
    expect(view.key).toBe("menu:any-to-md");
    expect(view.label).toBe("AnyToMd：转换为 Markdown");
    expect(host.menus).toHaveLength(1);
    // 标题按打开菜单那一刻的偏好求值，不需要重挂
    expect(host.menus[0].title()).toBe("AnyToMd：转换为 Markdown");
    expect(host.menus[0].match({} as never)).toBe(true);

    prefs["any-to-md"] = {
      "menu:any-to-md": { label: "转 Markdown", hidden: true, icon: "file-type" },
    };
    registry.apply("any-to-md", "menu:any-to-md");
    expect(host.menus[0].title()).toBe("转 Markdown");
    expect(host.menus[0].icon()).toBe("file-type");
    expect(host.menus[0].match({} as never)).toBe(false);
    // 只改偏好，不重挂监听（否则热重载场景会越堆越多）
    expect(host.menus).toHaveLength(1);
  });

  it("功能主动撤销命令时登记行一起消失，不会再被「显示」复活", () => {
    const { host, registry } = makeRegistry({});
    registry.addCommand("style-settings", { id: "toggle", name: "切换样式" });
    expect(host.names()).toEqual(["切换样式"]);

    registry.removeCommand("style-settings", "toggle");
    expect(host.names()).toEqual([]);
    expect(registry.list("style-settings")).toEqual([]);
  });

  it("功能停用时清掉登记，连同中途重新显示过的条目", () => {
    const { host, registry, prefs } = makeRegistry({});
    registry.addCommand("wiki", { id: "a", name: "A" });
    registry.addRibbonIcon("wiki", "message-square", "图标", () => undefined);

    // 用户先隐藏再显示：注册时拿到的元素已经不是当前挂载的那一个
    prefs.wiki = { "ribbon:图标": { hidden: true } };
    registry.apply("wiki", "ribbon:图标");
    prefs.wiki = {};
    registry.apply("wiki", "ribbon:图标");

    registry.clearFeature("wiki");
    expect(host.commands.size).toBe(0);
    expect(host.ribbons.every((ribbon) => ribbon.el.removed)).toBe(true);
    expect(registry.list("wiki")).toEqual([]);  });
});
