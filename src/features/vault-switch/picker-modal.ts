/**
 * 仓库选择弹窗：命令面板与设置卡片共用的目标仓库选择器。
 * 仓库列表来自 Obsidian 内部 vault-list，排除当前仓库。
 */
import { SuggestModal } from "obsidian";
import type { VaultSwitchController } from "./controller";
import { normalizeVaultPath } from "./core";
import type { VaultEntry } from "./types";

function displayName(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function openVaultPicker(controller: VaultSwitchController): void {
  new VaultPickerModal(controller).open();
}

class VaultPickerModal extends SuggestModal<VaultEntry> {
  private readonly entries: VaultEntry[];

  constructor(private readonly controller: VaultSwitchController) {
    super(controller.app);
    this.setPlaceholder("选择要切换到的仓库…");
    const current = normalizeVaultPath(controller.getCurrentPath());
    this.entries = controller
      .listVaults()
      .filter((v) => normalizeVaultPath(v.path) !== current);
  }

  getSuggestions(query: string): VaultEntry[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.entries;
    return this.entries.filter((v) => v.path.toLowerCase().includes(q));
  }

  renderSuggestion(vault: VaultEntry, el: HTMLElement): void {
    el.createDiv({ text: displayName(vault.path) });
    el.createEl("small", { text: vault.path, cls: "mod-muted" });
  }

  onChooseSuggestion(vault: VaultEntry): void {
    // 接管失败时 controller 内部已给出提示，这里不重复
    this.controller.switchToVault(vault.path);
  }
}
