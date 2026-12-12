/**
 * 功能注册的 Obsidian 能力登记表：把每个功能注册的命令与功能区图标记下来，
 * 按用户偏好决定是否真的挂载、用什么名字与图标，并支持运行时改完立即生效。
 *
 * 只依赖 FeatureHost 暴露的三个方法，不碰 DOM（隐藏功能图标时返回的占位元素由
 * 调用方注入工厂，测试里可以传假对象），因此可以在 Node 下直接单测。
 */
import type { Command } from "obsidian";
import {
  capabilityEntryId,
  capabilityKey,
  isCapabilityHidden,
  resolveCapabilityIcon,
  resolveCapabilityLabel,
  type CapabilityKind,
  type CapabilityPref,
  type CapabilityPrefs,
} from "./capabilities";
import type { FileMenuContribution } from "./host/menu";

/** 登记表需要宿主提供的能力（由插件实例实现） */
export interface CapabilityHost {
  addCommand(command: Command): Command;
  removeCommand(commandId: string): void;
  addRibbonIcon(
    icon: string,
    title: string,
    callback: (event: MouseEvent) => unknown,
  ): HTMLElement;
  /** 挂一条右键菜单贡献点；返回撤销函数（一般是作用域自己回收，这里留空实现即可） */
  addMenuItem(featureId: string, contribution: FileMenuContribution): () => void;
}

/** 设置弹窗里的一行：默认值 + 当前生效值 */
export interface CapabilityView {
  key: string;
  kind: CapabilityKind;
  defaultLabel: string;
  label: string;
  defaultIcon: string;
  icon: string;
  hidden: boolean;
}

interface Entry {
  featureId: string;
  key: string;
  kind: CapabilityKind;
  defaultLabel: string;
  defaultIcon: string;
  /** 命令的原始定义（含 checkCallback），改名时只覆盖 name */
  command?: Command;
  /**
   * 命令的**未加前缀** id。
   * Obsidian 的 `Plugin.addCommand` 会就地改写传入对象的 id / name（加上 `obplugin:` 与
   * `★ ObPlugin: ` 前缀），而 `Plugin.removeCommand` 只接受没加前缀的 id，
   * 所以这里必须自己记住原始 id，并且永远传副本进去。
   */
  commandId?: string;
  /** 功能区图标的点击回调 */
  callback?: (event: MouseEvent) => unknown;
  /** 右键菜单贡献点（标题 / 图标 / 是否显示在每次打开菜单时按最新偏好求值） */
  menu?: FileMenuContribution;
  /** 撤销菜单贡献的句柄 */
  menuDispose?: (() => void) | null;
  element: HTMLElement | null;
  mounted: boolean;
}

export class CapabilityRegistry {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly host: CapabilityHost,
    /** 读当前设置里的偏好；每次挂载都重新读，保证改完立即生效 */
    private readonly prefs: () => CapabilityPrefs,
    /** 隐藏时的占位元素工厂（功能会把返回值当图标元素，不能给 null） */
    private readonly createPlaceholder: () => HTMLElement = () => document.createElement("span"),
  ) {}

  /** 登记并挂载一条命令；返回原始定义，功能的 dispose 仍可用 id 撤销 */
  addCommand(featureId: string, command: Command): Command {
    const entry = this.register({
      featureId,
      key: capabilityKey("command", command.id),
      kind: "command",
      defaultLabel: command.name,
      defaultIcon: "",
      command,
      commandId: command.id,
    });
    return entry.command ?? command;
  }

  /** 登记并挂载一个功能区图标；隐藏时返回脱管的占位元素，`.remove()` 不会报错 */
  addRibbonIcon(
    featureId: string,
    icon: string,
    title: string,
    callback: (event: MouseEvent) => unknown,
  ): HTMLElement {
    const entry = this.register({
      featureId,
      key: this.uniqueKey(featureId, capabilityKey("ribbon", title)),
      kind: "ribbon",
      defaultLabel: title,
      defaultIcon: icon,
      callback,
    });
    return entry.element ?? this.createPlaceholder();
  }

  /** 登记一个右键菜单项；标题 / 图标 / 隐藏都按当前偏好实时求值 */
  addMenuItem(featureId: string, contribution: FileMenuContribution): void {
    this.register({
      featureId,
      key: this.uniqueKey(featureId, capabilityKey("menu", contribution.id)),
      kind: "menu",
      defaultLabel: typeof contribution.title === "string" ? contribution.title : contribution.id,
      defaultIcon: (typeof contribution.icon === "string" ? contribution.icon : "") ?? "",
      menu: contribution,
    });
  }

  /** 某个功能当前登记的能力（命令在前、图标次之，各按注册顺序） */
  list(featureId: string): CapabilityView[] {
    const views: CapabilityView[] = [];
    for (const entry of this.entries.values()) {
      if (entry.featureId !== featureId) continue;
      const pref = this.prefOf(entry);
      views.push({
        key: entry.key,
        kind: entry.kind,
        defaultLabel: entry.defaultLabel,
        label: resolveCapabilityLabel(pref, entry.defaultLabel),
        defaultIcon: entry.defaultIcon,
        icon: resolveCapabilityIcon(pref, entry.defaultIcon),
        hidden: isCapabilityHidden(pref),
      });
    }
    return views;
  }

  /** 偏好变更后重新挂载：隐藏即撤销，改名 / 换图标即按新值重挂 */
  apply(featureId: string, key: string): void {
    const entry = this.entries.get(capabilityEntryId(featureId, key));
    if (!entry) return;
    // 菜单项的标题 / 图标 / 隐藏都在打开菜单那一刻求值，不需要重挂监听
    if (entry.kind === "menu") return;
    this.unmount(entry);
    this.mount(entry);
  }

  /** 恢复某功能的全部默认值 */
  reset(featureId: string): void {
    for (const entry of this.entries.values()) {
      if (entry.featureId !== featureId) continue;
      if (entry.kind === "menu") continue;
      this.unmount(entry);
      this.mount(entry);
    }
  }

  /**
   * 功能主动撤销某条命令（例如样式设置的 class-toggle 被删掉）：
   * 注销登记行并撤销挂载，避免弹窗里留下一个已经不存在、点「显示」又把它复活的幽灵命令。
   */
  removeCommand(featureId: string, commandId: string): void {
    const id = capabilityEntryId(featureId, capabilityKey("command", commandId));
    const entry = this.entries.get(id);
    if (entry) {
      this.unmount(entry);
      this.entries.delete(id);
    }
    this.host.removeCommand(commandId);
  }

  /**
   * 功能停用时清空登记：把还挂着的命令 / 图标撤掉。
   * 功能自己的 dispose 也会撤销一次，重复调用对 Obsidian 无副作用。
   */
  clearFeature(featureId: string): void {
    for (const [id, entry] of [...this.entries]) {
      if (entry.featureId !== featureId) continue;
      this.unmount(entry);
      this.entries.delete(id);
    }
  }

  private register(entry: Omit<Entry, "element" | "mounted">): Entry {
    const id = capabilityEntryId(entry.featureId, entry.key);
    // 同一 id 重复注册（例如样式设置的 class-toggle 命令重新解析）：
    // 先撤掉旧的挂载点，避免留下两份元素
    const previous = this.entries.get(id);
    if (previous) this.unmount(previous);

    const next: Entry = { ...entry, element: null, mounted: false };
    this.entries.set(id, next);
    this.mount(next);
    return next;
  }

  private mount(entry: Entry): void {
    const pref = this.prefOf(entry);
    if (isCapabilityHidden(pref)) return;

    const label = resolveCapabilityLabel(pref, entry.defaultLabel);
    if (entry.kind === "command" && entry.command) {
      // 必须传副本：addCommand 会就地往 id / name 上加前缀，改坏我们留着的原始定义
      this.host.addCommand({
        ...entry.command,
        id: entry.commandId ?? entry.command.id,
        name: label,
      });
    } else if (entry.kind === "ribbon" && entry.callback) {
      entry.element = this.host.addRibbonIcon(
        resolveCapabilityIcon(pref, entry.defaultIcon),
        label,
        entry.callback,
      );
    } else if (entry.kind === "menu" && entry.menu) {
      // 标题 / 图标 / 是否显示都按「打开菜单那一刻」的偏好求值，改完立即生效，不用重挂监听
      const source = entry.menu;
      entry.menuDispose = this.host.addMenuItem(entry.featureId, {
        ...source,
        title: () => resolveCapabilityLabel(this.prefOf(entry), entry.defaultLabel),
        icon: () => resolveCapabilityIcon(this.prefOf(entry), entry.defaultIcon),
        match: (file) => !isCapabilityHidden(this.prefOf(entry)) && source.match(file),
      });
    }
    entry.mounted = true;
  }

  private unmount(entry: Entry): void {
    if (!entry.mounted) return;
    if (entry.kind === "command" && entry.command) {
      // removeCommand 只接受未加前缀的 id；用被改写过的 id 会删掉一个不存在的命令
      this.host.removeCommand(entry.commandId ?? entry.command.id);
    } else if (entry.kind === "menu") {
      entry.menuDispose?.();
      entry.menuDispose = null;
    } else {
      entry.element?.remove();
      entry.element = null;
    }
    entry.mounted = false;
  }

  private prefOf(entry: Entry): CapabilityPref | undefined {
    return this.prefs()[entry.featureId]?.[entry.key];
  }

  /** 同一功能里标题重复的图标加序号，保证两行各自独立 */
  private uniqueKey(featureId: string, base: string): string {
    if (!this.entries.has(capabilityEntryId(featureId, base))) return base;
    for (let index = 2; index < 100; index += 1) {
      const candidate = `${base}#${index}`;
      if (!this.entries.has(capabilityEntryId(featureId, candidate))) return candidate;
    }
    return `${base}#${Date.now()}`;
  }
}
