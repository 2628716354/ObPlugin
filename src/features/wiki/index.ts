/**
 * 「Wiki 维护」功能：LLM 对话面板 + ACP 代理 + Wiki 斜杠命令。
 *
 * 纯逻辑在 ./logic，协议与 ACP 在 ./llm，Obsidian 接线在 ./ui。
 */
import { Notice } from "obsidian";
import type { FeatureHost, FeatureModule } from "../../core/feature";
import { LlmChatView, VIEW_TYPE_LLM_CHAT } from "./ui/llm-chat-view";
import { wikiSettingsCard } from "./settings-card";

/** 打开（或聚焦）右侧 LLM 对话面板 */
async function openLlmChat(plugin: FeatureHost): Promise<void> {
  const { workspace } = plugin.app;
  const existing = workspace.getLeavesOfType(VIEW_TYPE_LLM_CHAT);
  if (existing.length > 0) {
    await workspace.revealLeaf(existing[0]);
    return;
  }

  const leaf = workspace.getRightLeaf(false);
  if (!leaf) {
    new Notice("无法打开右侧面板");
    return;
  }
  await leaf.setViewState({ type: VIEW_TYPE_LLM_CHAT, active: true });
  await workspace.revealLeaf(leaf);
}

function register(plugin: FeatureHost): void {
  plugin.registerView(VIEW_TYPE_LLM_CHAT, (leaf) => new LlmChatView(leaf, plugin));
  plugin.addCommand({
    id: "open-llm-chat",
    name: "打开 LLM 对话面板",
    callback: () => void openLlmChat(plugin),
  });
  plugin.addRibbonIcon("message-square", "LLM 对话", () => void openLlmChat(plugin));
}

export const wikiFeature: FeatureModule = {
  id: "wiki",
  name: "Wiki 维护",
  register,
  settingsCard: wikiSettingsCard,
};
