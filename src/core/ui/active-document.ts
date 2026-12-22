/**
 * 当前聚焦窗口的 Document 探测（多窗口 / popout 场景不要直接用全局 document）。
 *
 * Obsidian 把焦点所在窗口挂到 `globalThis.activeDocument`；旧环境或 Node 单测里退回 `document`。
 */
export function activeDocument(): Document | null {
  const scope = globalThis as { activeDocument?: Document; document?: Document };
  if (scope.activeDocument) return scope.activeDocument;
  if (scope.document) return scope.document;
  return null;
}

/**
 * 弹窗等需要「优先焦点窗口，其次活动叶子所在窗口，最后 document」的场景用。
 * 避免 activeLeaf 在另一个弹窗窗口里时把弹窗挂到看不见的文档上。
 */
export function focusedDocument(app?: {
  workspace?: {
    activeLeaf?: { view?: { containerEl?: { ownerDocument?: Document } } } | null;
  };
}): Document | null {
  const scope = globalThis as { activeDocument?: Document; document?: Document };
  if (scope.activeDocument) return scope.activeDocument;
  const leafDoc = app?.workspace?.activeLeaf?.view?.containerEl?.ownerDocument;
  if (leafDoc) return leafDoc;
  return scope.document ?? null;
}
