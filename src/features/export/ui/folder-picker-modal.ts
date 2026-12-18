/**
 * 批量导出用的文件夹选择器：列出全库文件夹（含「全库」根目录），输入即过滤。
 * 只做选择，导出流程由调用方接管。
 */
import { TFolder } from "obsidian";
import type { App } from "obsidian";

import { FuzzySuggestModal } from "../../../core/ui/suggest-modal";
export class FolderPickerModal extends FuzzySuggestModal<TFolder> {
  constructor(
    app: App,
    private readonly onChoose: (folder: TFolder) => void,
  ) {
    super(app);
    this.setPlaceholder("选择要批量导出的文件夹（含子文件夹）");
    this.setInstructions([
      { command: "↑↓", purpose: "选择文件夹" },
      { command: "↵", purpose: "开始导出" },
      { command: "esc", purpose: "取消" },
    ]);
  }

  getItems(): TFolder[] {
    const folders = this.app.vault
      .getAllLoadedFiles()
      .filter((file): file is TFolder => file instanceof TFolder);
    // 根目录排最前，其余按路径排序，顺序稳定
    return folders.sort((left, right) => {
      if (left.isRoot() !== right.isRoot()) return left.isRoot() ? -1 : 1;
      return left.path.localeCompare(right.path);
    });
  }

  getItemText(folder: TFolder): string {
    return folder.isRoot() ? `/（全库 ${this.app.vault.getMarkdownFiles().length} 篇）` : folder.path;
  }

  onChooseItem(folder: TFolder): void {
    this.onChoose(folder);
  }
}
