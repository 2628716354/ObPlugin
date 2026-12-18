/**
 * 「回收站浏览器」功能入口：侧边栏视图 + 打开 / 清空命令 + 功能区图标。
 *
 * 走 `vault.adapter`，桌面端与移动端都能用；系统回收站不归这里管。
 */
import { type WorkspaceLeaf } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { confirmAction } from "../../core/ui/confirm-modal";
import { TRASH_ROOT, TRASH_VIEW_TYPE } from "./core";
import { Trash } from "./model";
import { TrashExplorerView } from "./ui/view";
import { trashExplorerCard } from "./settings-card";

import { Notice } from "../../core/ui/notice";
const OPEN_COMMAND = "trash-explorer-open";
const EMPTY_COMMAND = "trash-explorer-empty";

/** 打开（或唤起已打开的）回收站侧边栏 */
async function openTrashExplorer(host: FeatureHost): Promise<void> {
  const workspace = host.app.workspace;
  let leaf = workspace.getLeavesOfType(TRASH_VIEW_TYPE)[0];
  if (!leaf) {
    const target: WorkspaceLeaf | null = workspace.getLeftLeaf(false);
    if (!target) return;
    await target.setViewState({ type: TRASH_VIEW_TYPE, active: true });
    leaf = workspace.getLeavesOfType(TRASH_VIEW_TYPE)[0];
  }
  if (!leaf) return;
  await workspace.revealLeaf(leaf);
  const view = leaf.view;
  if (view instanceof TrashExplorerView) await view.refresh();
}

/** 刷新所有已打开的回收站视图（删除笔记后同步列表） */
function refreshOpenViews(host: FeatureHost): void {
  for (const leaf of host.app.workspace.getLeavesOfType(TRASH_VIEW_TYPE)) {
    const view = leaf.view;
    if (view instanceof TrashExplorerView) void view.refresh();
  }
}

/** 命令面板里的「清空回收站」：不需要先打开视图 */
async function emptyTrash(host: FeatureHost): Promise<void> {
  const trash = new Trash(host.app.vault);
  await trash.refresh();
  if (trash.isEmpty) {
    new Notice("回收站已经是空的");
    return;
  }
  confirmAction(host.app, {
    title: "清空回收站",
    message: `将永久删除「${TRASH_ROOT}」里的全部内容，此操作不可撤销。`,
    cta: "清空回收站",
    onConfirm: () => {
      void (async () => {
        try {
          await trash.empty();
          new Notice("已清空回收站");
          refreshOpenViews(host);
        } catch (error) {
          console.warn("[obplugin] 清空回收站失败", error);
          new Notice("清空回收站失败", 6000);
        }
      })();
    },
  });
}

function register(host: FeatureHost): FeatureRegistration {
  const trash = new Trash(host.app.vault);

  host.registerView(TRASH_VIEW_TYPE, (leaf) => new TrashExplorerView(leaf, trash));

  // 与「清理附件」的 trash-2、「添加笔记属性」的 archive-restore 都区分开：
  // 用「历史记录」的时钟箭头，语义上是找回过往删除项
  host.addRibbonIcon("history", "回收站浏览器", () => void openTrashExplorer(host));

  host.addCommand({
    id: OPEN_COMMAND,
    name: "回收站：打开回收站浏览器",
    callback: () => void openTrashExplorer(host),
  });

  host.addCommand({
    id: EMPTY_COMMAND,
    name: "回收站：清空回收站",
    callback: () => void emptyTrash(host),
  });

  // 删除笔记（移入 .trash）后自动刷新已打开的视图
  const deleted = host.app.vault.on("delete", () => refreshOpenViews(host));
  host.scope.cleanup(() => host.app.vault.offref(deleted));
  // 停用功能 / 卸载插件时关掉侧边栏视图
  host.scope.cleanup(() => host.app.workspace.detachLeavesOfType(TRASH_VIEW_TYPE));

  return {
    dispose: () => {
      host.removeCommand(OPEN_COMMAND);
      host.removeCommand(EMPTY_COMMAND);
    },
  };
}

export const trashExplorerFeature: FeatureModule = {
  id: "trash-explorer",
  name: "回收站浏览器",
  register,
  settingsCard: trashExplorerCard,
};
