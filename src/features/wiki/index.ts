/**
 * 「Wiki 维护」功能：LLM 对话面板 + ACP 代理 + Wiki 斜杠命令。
 *
 * 纯逻辑在 ./logic，协议与 ACP 在 ./llm，Obsidian 接线在 ./ui。
 */
import { Notice } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { LlmChatView, VIEW_TYPE_LLM_CHAT } from "./ui/llm-chat-view";
import { wikiSettingsCard } from "./settings-card";

/** Obsidian 无法注销已注册的视图，全生命周期只注册一次 */
let viewRegistered = false;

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

function register(plugin: FeatureHost): FeatureRegistration {
  if (!viewRegistered) {
    plugin.registerView(VIEW_TYPE_LLM_CHAT, (leaf) => new LlmChatView(leaf, plugin));
    viewRegistered = true;
  }
  const command = plugin.addCommand({
    id: "open-llm-chat",
    name: "打开 LLM 对话面板",
    callback: () => void openLlmChat(plugin),
  });
  const ribbon = plugin.addRibbonIcon("message-square", "LLM 对话", () => void openLlmChat(plugin));

  return {
    dispose: () => {
      plugin.removeCommand(command.id);
      ribbon.remove();
      // 停用后关闭已打开的面板，避免继续占用侧边栏
      for (const leaf of plugin.app.workspace.getLeavesOfType(VIEW_TYPE_LLM_CHAT)) {
        leaf.detach();
      }
    },
  };
}

export const wikiFeature: FeatureModule = {
  id: "wiki",
  name: "LLM 对话 / Wiki 维护",
  register,
  settingsCard: wikiSettingsCard,
};
