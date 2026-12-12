/**
 * 「文件操作」功能：把系统剪贴板里的文件粘贴进 Vault，把 Vault 文件拖出到系统。
 *
 * 解决的问题：Obsidian 的文件列表既不认资源管理器的 Ctrl+C（Chromium 拿不到
 * CF_HDROP 路径），也不能把文件拖到别的程序。两条链路都走 Electron：
 * 剪贴板用 clipboard 读写文件路径，拖出用 webContents.startDrag 发起原生拖拽。
 *
 * 仅桌面端生效；移动端只保留功能卡片，不注册任何监听。
 */
import { Notice } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { getNodeRequire } from "../../core/node";
import { installDragOut, absoluteVaultPath } from "./drag-out";
import { readClipboardFilePaths, writeClipboardFilePaths } from "./os-clipboard";
import { isPathWithin, normalizeVaultPath } from "./paths";
import { explorerSelectionPath, isExplorerFocused, resolveTargetFolder } from "./selection";
import { fileOpsSettingsCard } from "./settings-card";
import { transferIntoVault, type TransferSource } from "./transfer";

/** 上一次在文件列表里复制/剪切的路径（用于区分「复制」还是「剪切」） */
interface PendingCut {
  paths: string[];
}

/** 编辑器 / 输入框里的粘贴交给 Obsidian 自己处理 */
function isTextTarget(element: Element | null): boolean {
  if (!element) return false;
  return Boolean(
    element.closest(
      ".cm-editor, .cm-content, input, textarea, select, [contenteditable='true'], .modal",
    ),
  );
}

function register(plugin: FeatureHost): FeatureRegistration {
  // 移动端没有 Electron：不挂监听，也不注册命令
  if (!getNodeRequire()) {
    return { dispose: () => undefined };
  }

  let pendingCut: PendingCut | null = null;

  /* ---------------- Ctrl+C / Ctrl+X：写系统剪贴板 ---------------- */

  const copySelection = (move: boolean): boolean => {
    const path = explorerSelectionPath();
    if (!path) return false;

    const absolute = absoluteVaultPath(plugin.app, path);
    if (!absolute) return false;
    if (!writeClipboardFilePaths([absolute])) {
      new Notice("写入系统剪贴板失败（当前环境不支持）");
      return false;
    }

    pendingCut = move ? { paths: [absolute] } : null;
    new Notice(move ? `已剪切：${path}` : `已复制：${path}`);
    return true;
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;

    const key = event.key.toLowerCase();
    if (key !== "c" && key !== "x") return;
    if (!isExplorerFocused()) return;
    // 编辑器里选中文字时 Ctrl+C 不能抢
    if (isTextTarget(document.activeElement)) return;

    if (copySelection(key === "x")) event.preventDefault();
  };

  /* ---------------- Ctrl+V：把文件搬进 Vault ---------------- */

  const pasteFiles = (): void => {
    const paths = readClipboardFilePaths();
    if (paths.length === 0) {
      new Notice("剪贴板里没有文件");
      return;
    }

    const folder = resolveTargetFolder(plugin.app);
    const adapter = plugin.app.vault.adapter as unknown as { getBasePath?: () => string };
    const base = typeof adapter.getBasePath === "function" ? adapter.getBasePath() : null;

    const sources: TransferSource[] = paths.map((absolute) => {
      // 已经在 Vault 里：走 Obsidian 自己的复制 / 移动（移动会自动更新双链）
      if (base && isPathWithin(base, absolute, true)) {
        const relative = normalizeVaultPath(absolute.slice(base.length));
        if (relative) return { vault: relative };
      }
      return { absolute };
    });

    const insideVault = sources.filter((source) => source.vault).map((source) => source.vault);
    const move = Boolean(
      pendingCut &&
        pendingCut.paths.length === paths.length &&
        insideVault.length === sources.length &&
        insideVault.every((path) => pendingCut?.paths.some((item) => item.endsWith(path as string))),
    );

    pendingCut = null;
    const target = folder || "Vault 根目录";

    void transferIntoVault(plugin.app, sources, folder, move).then((result) => {
      if (result.done > 0) {
        new Notice(`${move ? "已移动" : "已粘贴"} ${result.done} 个文件到 ${target}`);
      }
      if (result.failed.length > 0) {
        new Notice(`有 ${result.failed.length} 个文件失败：${result.failed.slice(0, 3).join("；")}`, 10000);
      }
    });
  };

  const onPaste = (event: ClipboardEvent): void => {
    // 编辑器里的文本 / 图片粘贴不拦
    if (isTextTarget(document.activeElement)) return;

    const paths = readClipboardFilePaths();
    if (paths.length === 0) return;

    event.preventDefault();
    pasteFiles();
  };

  /* ---------------- 命令：不依赖焦点也能用 ---------------- */

  const commands = [
    plugin.addCommand({
      id: "file-ops-copy-selection",
      name: "复制所选文件（写入系统剪贴板）",
      callback: () => copySelection(false),
    }),
    plugin.addCommand({
      id: "file-ops-cut-selection",
      name: "剪切所选文件（写入系统剪贴板）",
      callback: () => copySelection(true),
    }),
    plugin.addCommand({
      id: "file-ops-paste-files",
      name: "粘贴文件到所选文件夹",
      callback: () => pasteFiles(),
    }),
  ];

  const removeDragOut = installDragOut(plugin.app);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("paste", onPaste, true);

  return {
    dispose: () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("paste", onPaste, true);
      removeDragOut();
      for (const command of commands) plugin.removeCommand(command.id);
    },
  };
}

export const fileOpsFeature: FeatureModule = {
  id: "file-ops",
  name: "文件操作",
  register,
  settingsCard: fileOpsSettingsCard,
};
