/**
 * 【悬浮编辑器：Obsidian 内部接口适配层】
 *
 * 原版 Hover Editor 依赖 Page Preview 核心插件的 `onLinkHover` 与
 * `WorkspaceSplit` / `createLeafInParent` 这类未公开 API。这里把访问方式集中到一处：
 * 一旦某次 Obsidian 升级把它们改名，只需要改这个文件，并在失效时安全退回原生悬浮预览。
 */
import { App, Workspace, WorkspaceLeaf, WorkspaceSplit } from "obsidian";

type AnyFunction = (...args: unknown[]) => unknown;

/** 极简 monkey-patch：只替换给定方法，返回按相反顺序还原的函数 */
export function around(
  target: object,
  patches: Record<string, (old: AnyFunction) => AnyFunction>,
): () => void {
  const restores: Array<() => void> = [];

  for (const [key, factory] of Object.entries(patches)) {
    const record = target as unknown as Record<string, unknown>;
    const old = record[key];
    if (typeof old !== "function") continue;
    const hadOwn = Object.prototype.hasOwnProperty.call(target, key);

    record[key] = factory(old as AnyFunction);
    restores.push(() => {
      if (hadOwn) record[key] = old;
      else delete record[key];
    });
  }

  return () => {
    for (const restore of restores.reverse()) restore();
  };
}

type SplitConstructor = new (workspace: Workspace, direction: "vertical" | "horizontal") => WorkspaceSplit;

/**
 * 创建一个不参与工作区布局的 split：挂上 getRoot / getContainer 后，
 * 里面 createLeafInParent 出来的真实视图才能正常解析资源与快捷键。
 */
export function createDetachedSplit(workspace: Workspace): WorkspaceSplit {
  const Split = WorkspaceSplit as unknown as SplitConstructor;
  const split = new Split(workspace, "vertical");
  const internal = split as unknown as {
    getRoot?: () => unknown;
    getContainer?: () => unknown;
  };
  internal.getRoot = () => workspace.rootSplit;
  internal.getContainer = () => workspace.rootSplit;
  return split;
}

/** split 的根 DOM；`WorkspaceItem.containerEl` 没有出现在公开类型里 */
export function splitContainerEl(split: WorkspaceSplit): HTMLElement {
  return (split as unknown as { containerEl: HTMLElement }).containerEl;
}

/**
 * 在指定 split 里建 leaf。Obsidian 1.8.7 起 `createLeafInParent` 会把新 leaf 设为
 * active，这里临时把 `setActiveLeaf` 变成空操作，避免悬浮窗一出现就抢走主编辑器焦点。
 */
export function createLeafQuietly(workspace: Workspace, split: WorkspaceSplit): WorkspaceLeaf {
  const restore = around(workspace as unknown as object, {
    setActiveLeaf: () => () => undefined,
  });
  try {
    return workspace.createLeafInParent(split, 0);
  } finally {
    restore();
  }
}

export interface PagePreviewPluginLike {
  enabled?: boolean;
  instance?: { constructor?: { prototype?: Record<string, unknown> } };
  enable?: () => void;
  disable?: () => void;
}

/** 取 Page Preview 核心插件（未启用 / 不存在时返回 null） */
export function getPagePreviewPlugin(app: App): PagePreviewPluginLike | null {
  const internal = (app as unknown as {
    internalPlugins?: { plugins?: Record<string, PagePreviewPluginLike | undefined> };
  }).internalPlugins;
  return internal?.plugins?.["page-preview"] ?? null;
}

/**
 * 让 Page Preview 重新绑定事件处理器：它在 enable 时把 `onLinkHover` 绑成回调，
 * 直接改原型不会影响已绑定的函数，必须 disable → enable 一次。
 */
export function recyclePagePreview(plugin: PagePreviewPluginLike): void {
  if (!plugin.enabled) return;
  try {
    plugin.disable?.();
    plugin.enable?.();
  } catch (error) {
    console.warn("[obplugin] 重载 Page Preview 失败", error);
  }
}
