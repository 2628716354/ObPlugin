/**
 * 仓库选择弹窗：命令面板与设置卡片共用的目标仓库选择器。
 * 仓库列表来自 Obsidian 内部 vault-list，排除当前仓库。
 *
 * 排序（v1.40.35）：上次切换过的目标排首项 → 已在后台有窗口的（可原地秒切）→ 其余。
 * 排除当前仓库后，只有两个仓库的场景下列表里只剩一个条目，回车即切。
 */

import type { VaultSwitchController } from "./controller";
import { normalizeVaultPath, orderVaultsForPicker } from "./core";
import type { VaultEntry } from "./types";

import { SuggestModal } from "../../core/ui/suggest-modal";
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
    const candidates = controller
      .listVaults()
      .filter((v) => normalizeVaultPath(v.path) !== current);
    this.entries = orderVaultsForPicker(
      candidates,
      controller.getLastTarget(),
      (path) => controller.isVaultOpen(path),
    );
  }

  getSuggestions(query: string): VaultEntry[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.entries;
    return this.entries.filter((v) => v.path.toLowerCase().includes(q));
  }

  renderSuggestion(vault: VaultEntry, el: HTMLElement): void {
    el.createDiv({ text: displayName(vault.path) });
    // 有后台窗口 = 原地秒切；没有 = 会新开一个窗口（当前窗口随后隐藏）
    const hint = this.controller.isVaultOpen(vault.path)
      ? "已在后台 · 原地切换"
      : "未打开 · 新开窗口";
    el.createEl("small", { text: `${vault.path} · ${hint}`, cls: "mod-muted" });
  }

  onChooseSuggestion(vault: VaultEntry): void {
    // 接管失败时 controller 内部已给出提示，这里不重复
    this.controller.switchToVault(vault.path);
  }
}
