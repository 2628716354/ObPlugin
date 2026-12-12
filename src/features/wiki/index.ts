/**
 * 「Wiki 维护」功能：LLM 对话面板 + ACP 代理 + Wiki 斜杠命令。
 *
 * 纯逻辑在 ./logic，协议与 ACP 在 ./llm，Obsidian 接线在 ./ui。
 */
import { Notice } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { selectMovesBack } from "./logic/paths";
import { LlmChatView, VIEW_TYPE_LLM_CHAT } from "./ui/llm-chat-view";
import { VaultGit, readLastIngest, resolveBasePath } from "./ui/vault-git";
import { WikiService } from "./ui/wiki-service";
import { wikiSettingsCard } from "./settings-card";
import { errorMessage } from "../../core/errors";

/** Obsidian 无法注销已注册的视图，全生命周期只注册一次 */
let viewRegistered = false;

/**
 * 把快照里记录「已被归档到 legacy」的素材搬回 raw。
 * 只处理本次指令自己移动过的文件，raw 里已有同名文件时跳过（不动用户的东西）。
 */
async function restoreArchivedNotes(
  plugin: FeatureHost,
  moved: { from: string; to: string }[],
): Promise<number> {
  if (moved.length === 0) return 0;
  const adapter = plugin.app.vault.adapter;
  const existing = new Set<string>();
  for (const item of moved) {
    if (await adapter.exists(item.to)) existing.add(item.to);
    if (await adapter.exists(item.from)) existing.add(item.from);
  }

  let count = 0;
  for (const item of selectMovesBack(moved, existing)) {
    try {
      await adapter.rename(item.to, item.from);
      count += 1;
    } catch (error) {
      console.warn("[obplugin] 回滚时移回素材失败", item, error);
    }
  }
  return count;
}

/** 回滚最近一次 Wiki 指令（ingest / lint / init）：恢复 Wiki 路径、删除新建页面、把已归档素材搬回 raw（仅桌面端 + Git 仓库） */
async function rollbackLastWikiChange(plugin: FeatureHost): Promise<void> {
  const record = await readLastIngest(plugin.app, plugin.manifest.id);
  if (!record) {
    new Notice("没有可回滚的 Wiki 快照（需要 Vault 是 Git 仓库，且最近一次指令有改动）", 8000);
    return;
  }
  const git = VaultGit.detect(record.base || resolveBasePath(plugin.app));
  if (!git) {
    new Notice("Vault 不是 Git 仓库，无法回滚 Wiki 指令", 8000);
    return;
  }
  try {
    const { restored, removed } = git.rollback(record.preHash, record.paths, record.created);
    // 恢复页面后重建索引，避免旧 tags.md 指向已回滚的页面
    const wiki = new WikiService(plugin.app, () => plugin.settings.llm.wikiRoot);
    await wiki.refreshIndex();
    // 页面回滚了但素材还在 legacy 的话，用户会以为「笔记不见了」——按记录搬回 raw
    const movedBack = await restoreArchivedNotes(plugin, record.moved ?? []);
    const tail = movedBack > 0 ? ` 已把 ${movedBack} 篇素材移回 raw。` : "";
    new Notice(
      `已回滚最近一次 Wiki 指令（${record.label}）：恢复 ${restored} 个路径，删除 ${removed} 个新建页面。${tail}`,
      10000,
    );
  } catch (error) {
    const message = errorMessage(error);
    new Notice(`回滚失败：${message}`, 10000);
  }
}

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
  const rollback = plugin.addCommand({
    // id 保持不变，兼容用户已绑定的快捷键
    id: "rollback-last-ingest",
    name: "回滚最近一次 Wiki 指令",
    callback: () => void rollbackLastWikiChange(plugin),
  });

  return {
    dispose: () => {
      plugin.removeCommand(command.id);
      plugin.removeCommand(rollback.id);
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
