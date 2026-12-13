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
 * 注意 Obsidian 的方向命名：`vertical` 是左右分栏（flex-row），`horizontal` 是上下分栏。
 */
export function createDetachedSplit(
  workspace: Workspace,
  direction: "vertical" | "horizontal" = "vertical",
): WorkspaceSplit {
  const Split = WorkspaceSplit as unknown as SplitConstructor;
  const split = new Split(workspace, direction);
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

/** 工作区容器的最小可用面：split 与 tabs 都有这两个方法 */
type WorkspaceParentLike = {
  insertChild(index: number, item: WorkspaceLeaf): void;
  removeChild(item: WorkspaceLeaf): void;
};

/** 把 leaf 从当前父容器里摘下来（parent 为 null 时什么也不做） */
export function detachItem(item: WorkspaceLeaf | WorkspaceSplit): void {
  const parent = (item as unknown as { parent?: WorkspaceParentLike | null }).parent;
  parent?.removeChild(item as WorkspaceLeaf);
}

/** 把 leaf 或嵌套 split 追加进父 split；index 为 -1 表示末尾 */
export function attachItem(
  parent: WorkspaceSplit,
  index: number,
  item: WorkspaceLeaf | WorkspaceSplit,
): void {
  (parent as unknown as WorkspaceParentLike).insertChild(index, item as WorkspaceLeaf);
}

type WorkspaceInternals = {
  activeLeaf: WorkspaceLeaf | null;
  iterateLeaves(
    parent: unknown,
    callback: (leaf: WorkspaceLeaf & { parentSplit?: WorkspaceParentLike | null }) => void,
  ): void;
};

/**
 * 把悬浮窗里的 leaf「停靠」回工作区，做法与原版 Hover Editor 的
 * `dockPopoverToWorkspace` 一致：先从游离 split 摘下，再追加到第一个标签组，
 * 最后按原生方式激活（激活时才把 leaf 的内容 DOM 挂进 tabs）。
 *
 * `fromSplit` 不传时从 leaf 当前父容器自动摘除（用于嵌套分栏里的 leaf）。
 * 返回 false 表示找不到可停靠的标签组，调用方应保持窗口原样。
 */
export function dockLeafToWorkspace(
  workspace: Workspace,
  leaf: WorkspaceLeaf,
  fromSplit?: WorkspaceSplit | null,
): boolean {
  const ws = workspace as unknown as WorkspaceInternals;
  const parents: WorkspaceParentLike[] = [];
  ws.iterateLeaves(workspace.rootSplit, (item) => {
    if (parents.length > 0) return;
    const parent = item.parentSplit ?? null;
    if (parent) parents.push(parent);
  });
  if (parents.length === 0) return false;
  const target = parents[0];

  if (fromSplit) (fromSplit as unknown as WorkspaceParentLike).removeChild(leaf);
  else detachItem(leaf);
  target.insertChild(-1, leaf);
  // 先清空再激活：否则 setActiveLeaf 可能认为 leaf 已经是活动页而跳过 tab 切换
  ws.activeLeaf = null;
  workspace.setActiveLeaf(leaf, false, true);
  return true;
}

/**
 * 启动原生标签拖拽：和 Obsidian 页签的 dragstart 一样把 leaf 交给工作区，
 * 拖动过程中会出现原生的拆分 / 停靠指示，松手后 leaf 直接进入目标分组。
 */
export function startLeafDrag(workspace: Workspace, event: DragEvent, leaf: WorkspaceLeaf): void {
  const ws = workspace as unknown as {
    onDragLeaf?: (event: DragEvent, leaf: WorkspaceLeaf) => void;
  };
  ws.onDragLeaf?.(event, leaf);
}

/** leaf 当前挂在哪个父容器上（用于判断拖拽后是否已离开游离 split） */
export function leafParentOf(leaf: WorkspaceLeaf): unknown {
  return (leaf as unknown as { parentSplit?: unknown }).parentSplit ?? null;
}
