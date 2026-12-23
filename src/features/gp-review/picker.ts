/**
 * GP复盘：设置卡片里的 Vault Markdown 文件选择器。
 * 用自研 SuggestModal，不依赖 Obsidian 内部选择器 DOM。
 */
import { TFile, type App } from "obsidian";
import { SuggestModal } from "../../core/ui/suggest-modal";

class GpNotePicker extends SuggestModal<TFile> {
  constructor(
    app: App,
    private readonly label: string,
    private readonly onPick: (file: TFile) => void,
  ) {
    super(app);
    this.setPlaceholder(`选择${label}（输入文件名 / 路径过滤）…`);
  }

  getSuggestions(query: string): TFile[] {
    const keyword = query.trim().toLowerCase();
    return this.app.vault
      .getMarkdownFiles()
      .filter((file) => !keyword || file.path.toLowerCase().includes(keyword))
      .sort((a, b) => a.path.localeCompare(b.path, "zh-CN"))
      .slice(0, 50);
  }

  renderSuggestion(file: TFile, el: HTMLElement): void {
    el.createDiv({ cls: "obplugin-gp-suggest-title", text: file.basename });
    el.createDiv({ cls: "obplugin-gp-suggest-path", text: file.path });
  }

  onChooseSuggestion(file: TFile): void {
    this.onPick(file);
  }
}

export function pickGpReviewNote(
  app: App,
  label: string,
  onPick: (file: TFile) => void,
): void {
  new GpNotePicker(app, label, onPick).open();
}
