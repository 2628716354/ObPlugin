/**
 * 弹窗选择文件的通用交互层：把文件拖进弹窗、或 Ctrl/⌘+V 粘贴文件。
 *
 * 压缩包导入与 GP 复盘上传截图各自都要这套行为，之前各写了一份完全相同的
 * dragover / dragleave / drop 监听与「files 为空时再从 items 取」的粘贴兜底，现收在此处。
 * 只处理「拿到 File 列表」，具体校验（.zip / 图片）与后续动作仍由调用方决定。
 */

/** 把文件粘贴 / 拖放事件里的文件搬出来（兼容只填 items 的环境，去重同一文件） */
export function clipboardFiles(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const out: File[] = [];
  const push = (file: File | null): void => {
    if (!file) return;
    if (out.some((item) => item.name === file.name && item.size === file.size)) return;
    out.push(file);
  };
  for (const file of Array.from(data.files ?? [])) push(file);
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === "file") push(item.getAsFile());
  }
  return out;
}

/**
 * 给弹窗根元素绑定「拖入文件」：拖动经过时加 `is-dragover`，松手交回文件列表。
 * 返回清理函数（移除监听并摘掉高亮类），调用方在弹窗关闭时执行即可。
 */
export function bindFileDrop(target: HTMLElement, onDrop: (files: File[]) => void): () => void {
  const clear = (): void => target.classList.remove("is-dragover");
  const onDragOver = (event: DragEvent): void => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    target.classList.add("is-dragover");
  };
  const onDragLeave = (event: DragEvent): void => {
    const next = event.relatedTarget as Node | null;
    if (!next || !target.contains(next)) clear();
  };
  const onDropEvent = (event: DragEvent): void => {
    event.preventDefault();
    clear();
    onDrop(Array.from(event.dataTransfer?.files ?? []));
  };
  target.addEventListener("dragover", onDragOver);
  target.addEventListener("dragleave", onDragLeave);
  target.addEventListener("drop", onDropEvent);
  return () => {
    target.removeEventListener("dragover", onDragOver);
    target.removeEventListener("dragleave", onDragLeave);
    target.removeEventListener("drop", onDropEvent);
    clear();
  };
}
