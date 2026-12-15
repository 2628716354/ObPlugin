/**
 * 文本下载组件：Blob URL + 临时链接触发浏览器下载。
 *
 * 样式设置的导出弹窗与「Key 清单」弹窗各写过一份 Blob 下载，统一到这里；
 * 立即 revoke 会让部分浏览器拿不到 Blob，所以延迟一秒再回收。
 */
import { createIconButton } from "./icon-button";

export interface DownloadTextOptions {
  /** 要下载的文本 */
  text: string;
  /** 下载文件名（含扩展名） */
  filename: string;
  /** MIME，默认 `application/json` */
  mime?: string;
  /** 所属窗口文档，默认当前 document */
  doc?: Document;
}

/** 把文本作为文件下载 */
export function downloadText(options: DownloadTextOptions): void {
  const doc = options.doc ?? (typeof document === "undefined" ? null : document);
  if (!doc) return;
  const url = URL.createObjectURL(
    new Blob([options.text], { type: options.mime ?? "application/json" }),
  );
  const link = doc.createElement("a");
  link.href = url;
  link.download = options.filename;
  link.click();
  const timer = doc.defaultView?.setTimeout ?? setTimeout;
  timer(() => URL.revokeObjectURL(url), 1000);
}

export interface DownloadButtonOptions {
  /** 要下载的文本；传函数则点击时现取（可编辑输入框取当前值） */
  text: string | (() => string);
  filename: string;
  mime?: string;
  /** 悬浮提示，默认「下载」 */
  tip?: string;
  /** 额外类名 */
  cls?: string;
}

/** 行内下载图标按钮（复制 / 下载这类右上角图标动作共用） */
export function addDownloadButton(
  parent: HTMLElement,
  options: DownloadButtonOptions,
): HTMLButtonElement {
  return createIconButton(parent, {
    icon: "download",
    tooltip: options.tip ?? "下载",
    baseClass: "clickable-icon",
    cls: options.cls,
    onClick: () => {
      const text = typeof options.text === "function" ? options.text() : options.text;
      downloadText({
        text,
        filename: options.filename,
        mime: options.mime,
        doc: parent.ownerDocument,
      });
    },
  });
}
