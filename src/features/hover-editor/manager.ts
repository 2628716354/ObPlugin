/**
 * 悬浮编辑器窗口管理：创建、去重、置顶、数量上限与关闭。
 *
 * 悬停触发时先关掉未钉住的旧窗口；同一篇笔记已打开时只置顶，不重复建窗。
 */
import { Notice, TFile, parseLinktext } from "obsidian";
import type { FeatureHost } from "../../core/feature";
import { HoverWindow } from "./window";

export class HoverEditorManager {
  private windows: HoverWindow[] = [];
  private topZ = 60;

  constructor(private readonly host: FeatureHost) {}

  private get settings() {
    return this.host.settings.hoverEditor;
  }

  get hasWindows(): boolean {
    return this.windows.some((window) => !window.isClosed);
  }

  /**
   * 处理一次 `hover-link`：只有能解析成 Markdown 笔记时才接管。
   * 返回 true 表示已创建悬浮窗，调用方不要再走原生 Page Preview。
   */
  handleHover(
    targetEl: HTMLElement | null | undefined,
    linkText: string,
    sourcePath: string,
  ): boolean {
    if (this.host.scope.disposed || !targetEl || !linkText) return false;
    // 悬浮窗内部的双链交给窗内编辑器自己处理，避免无限套娃
    if (targetEl.closest(".obplugin-hover-window")) return false;
    // 弹窗窗口暂不支持：内部 leaf 会落在主窗口的 DOM 里
    if (targetEl.ownerDocument !== document) return false;

    const file = this.resolveMarkdown(linkText, sourcePath);
    if (!file) return false;

    this.closeUnpinned();
    void this.open(file, linkText, sourcePath, targetEl, this.settings.pinByDefault);
    return true;
  }

  /** 把链接 / 路径解析成 Markdown 文件；解析不到时返回 null（交给原生预览） */
  resolveMarkdown(linkText: string, sourcePath: string): TFile | null {
    const link = parseLinktext(linkText);
    const file = link.path
      ? this.host.app.metadataCache.getFirstLinkpathDest(link.path, sourcePath)
      : this.host.app.vault.getAbstractFileByPath(sourcePath);
    return file instanceof TFile && file.extension === "md" ? file : null;
  }

  /** 打开悬浮窗；同文件已打开时只置顶并返回已有窗口 */
  async open(
    file: TFile,
    linkText: string,
    sourcePath: string,
    targetEl?: HTMLElement,
    pinned = false,
  ): Promise<HoverWindow | null> {
    const existing = this.windows.find(
      (window) => !window.isClosed && window.file.path === file.path,
    );
    if (existing) {
      existing.reveal();
      return existing;
    }

    await this.trimWindows();

    const window = new HoverWindow(
      this.host,
      {
        file,
        linkText,
        sourcePath,
        targetEl,
        pinned,
        zIndex: ++this.topZ,
        index: this.windows.length,
      },
      (closed) => this.forget(closed),
      (raised) => this.raise(raised),
    );
    this.windows.push(window);

    try {
      await window.open();
    } catch (error) {
      console.error("[obplugin] 打开悬浮编辑器失败", error);
      await window.close();
      new Notice(`无法打开悬浮编辑器：${file.basename}`);
      return null;
    }
    return window;
  }

  /** 命令：把当前笔记以钉住的悬浮窗打开 */
  openPinned(file: TFile): void {
    void this.open(file, file.path, file.path, undefined, true);
  }

  closeUnpinned(): void {
    for (const window of [...this.windows]) {
      if (!window.isClosed && !window.isPinned) void window.close();
    }
  }

  /** 关闭最上层的窗口（Esc） */
  closeTopmost(): void {
    const window = [...this.windows].reverse().find((item) => !item.isClosed);
    if (window) void window.close();
  }

  /** 文件被删除时关掉对应窗口 */
  closeForPath(path: string): void {
    for (const window of [...this.windows]) {
      if (!window.isClosed && window.file.path === path) void window.close();
    }
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.windows].map((window) => window.close()));
    this.windows = [];
  }

  private forget(window: HoverWindow): void {
    this.windows = this.windows.filter((item) => item !== window);
  }

  private raise(window: HoverWindow): void {
    window.el.style.zIndex = String(++this.topZ);
    this.windows = [...this.windows.filter((item) => item !== window), window];
  }

  /** 超过上限时优先关闭最早的未钉住窗口 */
  private async trimWindows(): Promise<void> {
    const limit = this.settings.maxWindows;
    while (this.windows.filter((window) => !window.isClosed).length >= limit) {
      const victim =
        this.windows.find((window) => !window.isClosed && !window.isPinned) ??
        this.windows.find((window) => !window.isClosed);
      if (!victim) break;
      await victim.close();
    }
  }
}
