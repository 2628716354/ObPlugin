/**
 * 回收站浏览器视图：Obsidian 左侧边栏里的一棵可搜索文件树。
 *
 * 交互与原版 obsidian-trash-explorer 一致：
 * - 顶部搜索框按路径过滤，文件夹只要有后代命中就保留；
 * - 每行显示名称与大小 / 子项数量，右侧「恢复」「永久删除」按钮；
 * - 清空回收站要二次确认；
 * - 空回收站给出提示（以及「需选择移到 Obsidian 回收站」的说明）。
 */
import { ItemView, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import { attachTooltip } from "../../../core/ui/tooltip";
import { confirmAction } from "../../../core/ui/confirm-modal";
import {
  buildTrashViewNodes,
  countTrashNodes,
  formatFolderStats,
  formatSize,
  TRASH_ROOT,
  TRASH_VIEW_TYPE,
  type TrashViewNode,
} from "../core";
import type { Trash, TrashItem } from "../model";

/** 按扩展名挑一个贴近文件浏览器的图标 */
function iconForFile(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "md") return "file-text";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"].includes(ext)) return "image";
  if (["mp3", "wav", "m4a", "ogg", "flac"].includes(ext)) return "audio-file";
  if (["mp4", "mov", "webm", "mkv"].includes(ext)) return "video";
  if (["zip", "7z", "rar", "gz", "tar"].includes(ext)) return "archive";
  return "file";
}

export class TrashExplorerView extends ItemView {
  private query = "";
  private listEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private loading = false;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly trash: Trash,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return TRASH_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "回收站";
  }

  getIcon(): string {
    return "archive-restore";
  }

  async onOpen(): Promise<void> {
    this.renderShell();
    await this.refresh();
  }

  /** 重新扫描 `.trash` 并重画列表；删除事件与恢复 / 删除后都走这里 */
  async refresh(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    try {
      await this.trash.refresh();
      this.renderList();
    } catch (error) {
      console.warn("[obplugin] 读取回收站失败", error);
      this.renderList("读取回收站失败，请确认 .trash 目录可访问。");
    } finally {
      this.loading = false;
    }
  }

  /* ------------------------------------------------------------ 外壳 */

  private renderShell(): void {
    const doc = this.contentEl.ownerDocument;
    this.contentEl.empty();
    this.contentEl.classList.add("obplugin-trash-view");

    const container = doc.createElement("div");
    container.className = "obplugin-trash";

    const toolbar = doc.createElement("div");
    toolbar.className = "obplugin-trash-toolbar";

    const searchWrap = doc.createElement("div");
    searchWrap.className = "obplugin-trash-search-wrap";
    const searchIcon = doc.createElement("span");
    searchIcon.className = "obplugin-trash-search-icon";
    setIcon(searchIcon, "search");
    const input = doc.createElement("input");
    input.type = "search";
    input.className = "obplugin-trash-search";
    input.placeholder = "按名称筛选…";
    input.spellcheck = false;
    input.addEventListener("input", () => {
      this.query = input.value;
      this.renderList();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      input.value = "";
      this.query = "";
      this.renderList();
    });
    searchWrap.append(searchIcon, input);

    toolbar.append(
      searchWrap,
      this.iconButton("refresh-cw", "刷新", () => void this.refresh()),
      this.iconButton("trash-2", "清空回收站", () => this.confirmEmpty()),
    );

    this.statusEl = doc.createElement("div");
    this.statusEl.className = "obplugin-trash-status";

    this.listEl = doc.createElement("div");
    this.listEl.className = "obplugin-trash-list";

    container.append(toolbar, this.statusEl, this.listEl);
    this.contentEl.append(container);
  }

  private iconButton(icon: string, label: string, onClick: () => void): HTMLElement {
    return this.itemButton(icon, label, false, onClick, "obplugin-trash-btn");
  }

  private itemButton(
    icon: string,
    label: string,
    danger: boolean,
    onClick: () => void,
    className = "obplugin-trash-action",
  ): HTMLElement {
    const doc = this.contentEl.ownerDocument;
    const button = doc.createElement("button");
    button.type = "button";
    button.className = danger ? `${className} is-danger` : className;
    setIcon(button, icon);
    button.setAttribute("aria-label", label);
    attachTooltip(button, label);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  /* ------------------------------------------------------------ 列表 */

  private renderList(error?: string): void {
    const list = this.listEl;
    if (!list) return;
    list.empty();
    if (this.statusEl) this.statusEl.textContent = "";

    if (error) {
      this.showEmpty(error);
      return;
    }
    if (this.trash.isEmpty) {
      this.showEmpty("回收站是空的。");
      return;
    }

    const nodes = buildTrashViewNodes(this.trash.items, this.query);
    if (nodes.length === 0) {
      this.showEmpty("没有匹配的项目。");
      return;
    }

    if (this.statusEl) this.statusEl.textContent = `${countTrashNodes(nodes)} 项`;
    for (const node of nodes) this.renderNode(node, list, 0);
  }

  private showEmpty(message: string): void {
    const doc = this.contentEl.ownerDocument;
    const empty = doc.createElement("div");
    empty.className = "obplugin-trash-empty";
    empty.textContent = message;
    this.listEl?.append(empty);

    if (message !== "回收站是空的。") return;
    const hint = doc.createElement("div");
    hint.className = "obplugin-trash-hint";
    hint.textContent =
      "需要先在「设置 → 文件与链接 → 删除文件」选择「移到 Obsidian 回收站」；系统回收站与本功能无关。";
    this.listEl?.append(hint);
  }

  private renderNode(
    node: TrashViewNode<TrashItem>,
    container: HTMLElement,
    depth: number,
  ): void {
    const doc = this.contentEl.ownerDocument;
    const item = node.item;

    const row = doc.createElement("div");
    row.className = "obplugin-trash-item";
    row.dataset.kind = item.kind;
    row.dataset.path = item.path;
    row.style.setProperty("--obplugin-trash-depth", String(depth));

    const icon = doc.createElement("span");
    icon.className = "obplugin-trash-icon";
    setIcon(icon, item.kind === "folder" ? "folder" : iconForFile(item.name));
    icon.setAttribute("aria-hidden", "true");

    const text = doc.createElement("div");
    text.className = "obplugin-trash-text";
    const name = doc.createElement("div");
    name.className = "obplugin-trash-name";
    name.textContent = item.name;
    name.title = item.name;
    const info = doc.createElement("div");
    info.className = "obplugin-trash-info";
    info.textContent =
      item.kind === "folder"
        ? formatFolderStats(item.children.map((child) => child.kind))
        : formatSize(item.size);
    text.append(name, info);

    const actions = doc.createElement("div");
    actions.className = "obplugin-trash-actions";
    actions.append(
      this.itemButton("rotate-ccw", "恢复", false, () => void this.restoreItem(item)),
      this.itemButton("trash-2", "永久删除", true, () => this.confirmDelete(item)),
    );

    row.append(icon, text, actions);
    container.append(row);

    if (node.nodes.length > 0) {
      const children = doc.createElement("div");
      children.className = "obplugin-trash-children";
      for (const child of node.nodes) this.renderNode(child, children, depth + 1);
      container.append(children);
    }
  }

  /* ------------------------------------------------------------ 操作 */

  private async restoreItem(item: TrashItem): Promise<void> {
    try {
      if (await item.restore()) {
        new Notice(`已恢复「${item.name}」`);
      } else {
        new Notice(`无法恢复「${item.name}」：目标位置已存在同名文件或文件夹`, 8000);
      }
      await this.refresh();
    } catch (error) {
      console.warn("[obplugin] 恢复回收站项目失败", error);
      new Notice(`恢复「${item.name}」失败`, 6000);
    }
  }

  private confirmDelete(item: TrashItem): void {
    confirmAction(this.app, {
      title: item.kind === "folder" ? "永久删除文件夹" : "永久删除文件",
      message: `确定要永久删除「${item.name}」吗？此操作不可撤销。`,
      cta: "永久删除",
      onConfirm: () => void this.deleteItem(item),
    });
  }

  private async deleteItem(item: TrashItem): Promise<void> {
    try {
      await item.remove();
      new Notice(`已永久删除「${item.name}」`);
      await this.refresh();
    } catch (error) {
      console.warn("[obplugin] 永久删除回收站项目失败", error);
      new Notice(`删除「${item.name}」失败`, 6000);
    }
  }

  private confirmEmpty(): void {
    if (this.trash.isEmpty) {
      new Notice("回收站已经是空的");
      return;
    }
    confirmAction(this.app, {
      title: "清空回收站",
      message: `将永久删除「${TRASH_ROOT}」里的全部内容，此操作不可撤销。`,
      cta: "清空回收站",
      onConfirm: () => void this.emptyTrash(),
    });
  }

  private async emptyTrash(): Promise<void> {
    try {
      await this.trash.empty();
      new Notice("已清空回收站");
      await this.refresh();
    } catch (error) {
      console.warn("[obplugin] 清空回收站失败", error);
      new Notice("清空回收站失败", 6000);
    }
  }
}
