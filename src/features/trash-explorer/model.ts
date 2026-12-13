/**
 * 回收站数据模型：全部走 `vault.adapter`（不是 Node fs），桌面端 / 移动端行为一致。
 *
 * - 回收站固定为 Vault 根下的 `.trash`；
 * - 恢复 = 按 `.trash` 里的相对路径搬回 Vault，父目录不存在时逐级创建；
 * - 目标位置已有同名文件 / 文件夹时拒绝恢复（不覆盖，避免误伤）；
 * - 永久删除 = `adapter.remove` / `adapter.rmdir(recursive)`。
 *
 * 注意：Obsidian 删除文件时会把它直接放进 `.trash` 根，原目录信息会丢，
 * 所以恢复只能还原 `.trash` 里保留的层级，这是 Obsidian 本身的限制。
 */
import { normalizePath, type DataAdapter, type ListedFiles, type Stat, type Vault } from "obsidian";
import { TRASH_ROOT, restorePathOf, trashBasename, trashParentDir } from "./core";

export type TrashItem = TrashedFile | TrashedFolder;

/** 名称排序：忽略大小写与重音，和文件浏览器的观感一致 */
const collator = new Intl.Collator(undefined, { sensitivity: "base" });
const compareName = (left: string, right: string) => collator.compare(left, right);

/** 逐级创建目录（adapter.mkdir 不保证递归，自己判断每一级更稳） */
async function ensureFolder(adapter: DataAdapter, dir: string): Promise<void> {
  let current = "";
  for (const segment of normalizePath(dir).split("/").filter(Boolean)) {
    current = current ? `${current}/${segment}` : segment;
    if (!(await adapter.exists(current))) await adapter.mkdir(current);
  }
}

/** 把回收站里的路径搬回 Vault；目标已存在或路径无效时返回 false */
async function restoreToVault(vault: Vault, path: string): Promise<boolean> {
  const target = restorePathOf(path);
  if (!target) return false;
  const adapter = vault.adapter;
  if (await adapter.exists(target)) return false;
  const parent = trashParentDir(target);
  if (parent) await ensureFolder(adapter, parent);
  await adapter.rename(path, target);
  return true;
}

abstract class TrashedBase {
  readonly name: string;
  readonly size: number;

  constructor(
    readonly vault: Vault,
    readonly path: string,
    readonly parent: TrashedFolder | null,
    stat: Stat | null,
  ) {
    this.path = normalizePath(path);
    this.name = trashBasename(this.path);
    this.size = stat?.size ?? 0;
  }

  /** 搬到 Vault 里；目标已存在返回 false（具体子类负责从父节点摘掉自己） */
  protected moveBack(): Promise<boolean> {
    return restoreToVault(this.vault, this.path);
  }

  abstract restore(): Promise<boolean>;

  abstract remove(): Promise<void>;
}

export class TrashedFile extends TrashedBase {
  readonly kind = "file" as const;

  async restore(): Promise<boolean> {
    const restored = await this.moveBack();
    if (restored) this.parent?.removeChild(this);
    return restored;
  }

  async remove(): Promise<void> {
    await this.vault.adapter.remove(this.path);
    this.parent?.removeChild(this);
  }
}

export class TrashedFolder extends TrashedBase {
  readonly kind = "folder" as const;
  children: TrashItem[] = [];

  get isEmpty(): boolean {
    return this.children.length === 0;
  }

  get fileCount(): number {
    return this.children.filter((child) => child.kind === "file").length;
  }

  get folderCount(): number {
    return this.children.length - this.fileCount;
  }

  async restore(): Promise<boolean> {
    const restored = await this.moveBack();
    if (restored) this.parent?.removeChild(this);
    return restored;
  }

  async remove(): Promise<void> {
    await this.vault.adapter.rmdir(this.path, true);
    this.parent?.removeChild(this);
  }

  removeChild(child: TrashItem): void {
    const index = this.children.indexOf(child);
    if (index !== -1) this.children.splice(index, 1);
  }
}

export class Trash {
  private readonly root: TrashedFolder;

  constructor(private readonly vault: Vault) {
    this.root = new TrashedFolder(vault, TRASH_ROOT, null, null);
  }

  get items(): TrashItem[] {
    return this.root.children;
  }

  get isEmpty(): boolean {
    return this.root.isEmpty;
  }

  /** 重新扫一遍 `.trash`；目录不存在时视为空 */
  async refresh(): Promise<void> {
    const adapter = this.vault.adapter;
    if (!(await adapter.exists(TRASH_ROOT))) {
      this.root.children = [];
      return;
    }
    const listed = await adapter.list(TRASH_ROOT);
    this.root.children = await this.buildItems(adapter, listed, this.root);
  }

  /** 清空整站（`.trash` 目录本身也一起删掉，之后 Obsidian 会重新创建） */
  async empty(): Promise<void> {
    const adapter = this.vault.adapter;
    if (await adapter.exists(TRASH_ROOT)) await adapter.rmdir(TRASH_ROOT, true);
    this.root.children = [];
  }

  /** 先列文件夹再列文件，各自按名称排序（与原插件一致） */
  private async buildItems(
    adapter: DataAdapter,
    listed: ListedFiles,
    parent: TrashedFolder,
  ): Promise<TrashItem[]> {
    const items: TrashItem[] = [];

    for (const path of [...listed.folders].sort(compareName)) {
      const stat = await adapter.stat(path).catch(() => null);
      const folder = new TrashedFolder(this.vault, path, parent, stat);
      const children = await adapter.list(path);
      folder.children = await this.buildItems(adapter, children, folder);
      items.push(folder);
    }

    for (const path of [...listed.files].sort(compareName)) {
      const stat = await adapter.stat(path).catch(() => null);
      items.push(new TrashedFile(this.vault, path, parent, stat));
    }

    return items;
  }
}
