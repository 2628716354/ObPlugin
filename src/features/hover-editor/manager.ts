/**
 * 悬浮编辑器窗口管理：创建、置顶、数量上限、拖拽拆分 / 拖出成新窗与关闭。
 *
 * 悬停触发时先关掉未钉住的旧窗口；每次悬停都新开一个，不做同文件复用。
 */
import { TFile, parseLinktext, type WorkspaceLeaf } from "obsidian";
import type { FeatureHost } from "../../core/feature";
import { HoverWindow } from "./window";
import type { HoverRect } from "./core";
import { detachItem } from "./internal";

import { Notice } from "../../core/ui/notice";
export class HoverEditorManager {
  /**
   * 悬浮窗层级：高于编辑器内容、低于 Obsidian 的 modal(50) / menu(65) / tooltip(70)。
   * 之前每次点击都自增 z-index，点几次就会盖住原生菜单，所以改为固定窗口数内的排序值。
   */
  private static readonly BASE_Z = 41;
  private windows: HoverWindow[] = [];
  /** layout-change 合并后的空窗清理定时器 */
  private pruneTimer = 0;

  constructor(private readonly host: FeatureHost) {
    // 拖拽搬 leaf 会触发 layout-change；延迟检查一遍空壳窗口，避免任何路径漏掉收尾
    this.host.scope.onWorkspace("layout-change", () => this.schedulePrune());
  }

  private schedulePrune(): void {
    if (this.pruneTimer) window.clearTimeout(this.pruneTimer);
    this.pruneTimer = window.setTimeout(() => {
      this.pruneTimer = 0;
      for (const item of [...this.windows]) item.pruneIfEmpty();
    }, 50);
  }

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

  /** 每次悬停都开一个新窗口；同一笔记重复预览时不再复用旧窗口 */
  async open(
    file: TFile,
    linkText: string,
    sourcePath: string,
    targetEl?: HTMLElement,
    pinned = false,
  ): Promise<HoverWindow | null> {
    await this.trimWindows();

    const window = new HoverWindow(
      this.host,
      {
        file,
        linkText,
        sourcePath,
        targetEl,
        pinned,
        zIndex: HoverEditorManager.BASE_Z + this.liveWindows().length,
        index: this.windows.length,
        onTearOut: (leaf, x, y, showNavbar) => this.tearOut(leaf, x, y, showNavbar),
      },
      (closed) => this.forget(closed),
      (raised) => this.raise(raised),
    );
    this.windows.push(window);
    this.applyStacking();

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

  /**
   * 把某一栏拖到所有悬浮窗之外：在松手位置新建一个钉住的小窗，
   * 直接接管该 leaf，滚动位置与撤销历史都保留（不重新打开文件）。
   */
  tearOut(leaf: WorkspaceLeaf, x: number, y: number, showNavbar = false): void {
    const file = (leaf.view as unknown as { file?: TFile }).file;
    if (!file) return;
    // 先同步摘下来：drop 之后紧接着的 dragend 才能判断它已离开源窗口
    detachItem(leaf);
    void this.openExisting(file, leaf, { left: x, right: x, top: y, bottom: y }, showNavbar);
  }

  private async openExisting(
    file: TFile,
    leaf: WorkspaceLeaf,
    anchor: HoverRect,
    showNavbar: boolean,
  ): Promise<void> {
    await this.trimWindows();
    const window = new HoverWindow(
      this.host,
      {
        file,
        linkText: file.path,
        sourcePath: file.path,
        anchor,
        pinned: true,
        existingLeaf: leaf,
        showNavbar,
        zIndex: HoverEditorManager.BASE_Z + this.liveWindows().length,
        index: this.windows.length,
        onTearOut: (item, x, y, navbar) => this.tearOut(item, x, y, navbar),
      },
      (closed) => this.forget(closed),
      (raised) => this.raise(raised),
    );
    this.windows.push(window);
    this.applyStacking();
    try {
      await window.open();
    } catch (error) {
      console.error("[obplugin] 拖出悬浮窗失败", error);
      await window.close();
    }
  }

  closeUnpinned(): void {
    for (const window of [...this.windows]) {
      if (!window.isClosed && !window.isPinned) void window.close();
    }
  }

  /** 关闭最上层的窗口（Esc） */
  closeTopmost(): void {
    const window = this.windows.findLast((item) => !item.isClosed);
    if (window) void window.close();
  }

  /** 文件被删除时关掉对应窗口 */
  closeForPath(path: string): void {
    for (const window of [...this.windows]) {
      if (!window.isClosed && window.file.path === path) void window.close();
    }
  }

  async closeAll(): Promise<void> {
    if (this.pruneTimer) {
      window.clearTimeout(this.pruneTimer);
      this.pruneTimer = 0;
    }
    await Promise.all([...this.windows].map((window) => window.close()));
    this.windows = [];
  }

  private forget(window: HoverWindow): void {
    this.windows = this.windows.filter((item) => item !== window);
    this.applyStacking();
  }

  private raise(window: HoverWindow): void {
    this.windows = [...this.windows.filter((item) => item !== window), window];
    this.applyStacking();
  }

  /** 按窗口顺序重排层级，最多 6 个窗口也不会碰到 Obsidian 的 menu(65) 层 */
  private applyStacking(): void {
    this.liveWindows().forEach((window, index) => {
      window.el.style.zIndex = String(HoverEditorManager.BASE_Z + index);
    });
  }

  private liveWindows(): HoverWindow[] {
    return this.windows.filter((window) => !window.isClosed);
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
