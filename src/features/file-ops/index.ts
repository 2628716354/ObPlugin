/**
 * 「文件操作」功能：把系统剪贴板里的文件粘贴进 Vault，把 Vault 文件拖出到系统。
 *
 * 解决的问题：Obsidian 的文件列表既不认资源管理器的 Ctrl+C（Chromium 拿不到
 * CF_HDROP 路径），也不能把文件拖到别的程序。两条链路都走 Electron：
 * 剪贴板用 clipboard 读写文件路径，拖出用 webContents.startDrag 发起原生拖拽。
 *
 * 交互约定：
 * - 文件列表选中文件后 Ctrl+C / Ctrl+X → 记进内部剪贴板，并尽力写系统剪贴板（跨应用）
 * - 选中（点过）文件夹后 Ctrl+V → 把内部或系统剪贴板里的文件搬进来
 * - 拖拽：**直接拖保持 Obsidian 原生行为**（移动文件、拖进编辑器插链接）；
 *   只有按住 Ctrl / Cmd 拖才转成系统级拖拽，用于拖出窗口交给其它程序
 *
 * 仅桌面端生效；移动端只保留功能卡片，不注册任何监听。
 */
import { Notice } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { getNodeRequire } from "../../core/node";
import { installDragOut, absoluteVaultPath } from "./drag-out";
import { readClipboardFilePaths, writeClipboardFilePaths } from "./os-clipboard";
import { isPathWithin, normalizeVaultPath, samePath } from "./paths";
import {
  currentExplorerPath,
  isExplorerFocused,
  noteExplorerPointer,
  resolveTargetFolder,
} from "./selection";
import { fileOpsSettingsCard } from "./settings-card";
import { transferIntoVault, type TransferSource } from "./transfer";

/** 内部剪贴板：即使系统剪贴板写不进去，Obsidian 内部复制/粘贴依然可用 */
interface InternalClipboard {
  paths: string[];
  move: boolean;
  /** 记录时间：过期作废，避免很久以后按 Ctrl+V 还在粘旧文件 */
  at: number;
}

/** 内部剪贴板有效期 */
const CLIPBOARD_TTL_MS = 10 * 60 * 1000;

/** 编辑器 / 输入框 / 弹窗里的复制粘贴交给 Obsidian 自己处理 */
function isTextTarget(element: Element | null): boolean {
  if (!element) return false;
  return Boolean(
    element.closest(
      ".cm-editor, .cm-content, input, textarea, select, [contenteditable='true'], .modal",
    ),
  );
}

/** 阅读模式里选中文字后 Ctrl+C 不能被抢 */
function hasTextSelection(): boolean {
  const selection = window.getSelection();
  return Boolean(selection && selection.toString().trim());
}

function register(plugin: FeatureHost): FeatureRegistration {
  // 移动端没有 Electron：不挂监听，也不注册命令
  if (!getNodeRequire()) {
    return { dispose: () => undefined };
  }

  let clipboard: InternalClipboard | null = null;
  let lastPasteAt = 0;

  /** 是否处于「文件列表上下文」：焦点在列表里，或列表里有选中项 / 刚点过条目 */
  const inExplorerContext = (): boolean => {
    if (isTextTarget(document.activeElement)) return false;
    if (hasTextSelection()) return false;
    return isExplorerFocused() || currentExplorerPath() !== null;
  };

  /* ---------------- Ctrl+C / Ctrl+X：写剪贴板 ---------------- */

  const copySelection = (move: boolean): boolean => {
    const path = currentExplorerPath();
    if (!path) {
      new Notice("请先在文件列表里选中文件或文件夹");
      return false;
    }

    const absolute = absoluteVaultPath(plugin.app, path);
    if (!absolute) {
      new Notice("当前环境不支持读取文件路径");
      return false;
    }

    // 内部剪贴板一定能用；系统剪贴板只是尽力而为（跨应用粘贴需要），写完再提示结果
    clipboard = { paths: [absolute], move, at: Date.now() };
    const label = move ? "已剪切" : "已复制";
    void writeClipboardFilePaths([absolute]).then((systemOk) => {
      new Notice(
        systemOk ? `${label}：${path}` : `${label}：${path}（无法写入系统剪贴板，仅 Obsidian 内可粘贴）`,
      );
    });
    return true;
  };

  /* ---------------- Ctrl+V：把文件搬进 Vault ---------------- */

  const pasteFiles = (): void => {
    // keydown 与 paste 事件可能同时到达，300ms 内只处理一次
    if (Date.now() - lastPasteAt < 300) return;
    lastPasteAt = Date.now();

    const fresh = clipboard && Date.now() - clipboard.at < CLIPBOARD_TTL_MS ? clipboard : null;
    const fromSystem = readClipboardFilePaths();
    const paths = fromSystem.length ? fromSystem : (fresh?.paths ?? []);

    if (paths.length === 0) {
      new Notice("剪贴板里没有文件");
      return;
    }

    // 只有「内部剪切」且剪贴板内容没变过，才算移动
    const move = Boolean(
      fresh?.move &&
        fresh.paths.length === paths.length &&
        fresh.paths.every((item) => paths.some((other) => samePath(item, other, true))),
    );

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

    clipboard = null;
    const target = folder || "Vault 根目录";

    void transferIntoVault(plugin.app, sources, folder, move).then((result) => {
      if (result.done > 0) {
        new Notice(`${move ? "已移动" : "已粘贴"} ${result.done} 个文件到 ${target}`);
      }
      if (result.failed.length > 0) {
        new Notice(
          `有 ${result.failed.length} 个文件失败：${result.failed.slice(0, 3).join("；")}`,
          10000,
        );
      }
    });
  };

  /* ---------------- 事件绑定 ---------------- */

  /** capture 阶段先记下点的是哪个条目：Obsidian 点文件夹不一定加 is-active */
  const onPointerDown = (event: MouseEvent): void => {
    noteExplorerPointer(event.target);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    if (!inExplorerContext()) return;

    const key = event.key.toLowerCase();
    if (key === "c" || key === "x") {
      if (copySelection(key === "x")) event.preventDefault();
      return;
    }
    if (key === "v") {
      event.preventDefault();
      pasteFiles();
    }
  };

  /** 系统级粘贴：焦点不在编辑器时也接住（有些环境下 Obsidian 会吞掉 Ctrl+V） */
  const onPaste = (event: ClipboardEvent): void => {
    if (isTextTarget(document.activeElement)) return;
    if (hasTextSelection()) return;

    const paths = readClipboardFilePaths();
    if (paths.length === 0) return;

    event.preventDefault();
    pasteFiles();
  };

  /* ---------------- 命令：不依赖焦点也能用 ---------------- */

  const commands = [
    plugin.addCommand({
      id: "file-ops-copy-selection",
      name: "复制所选文件（写入剪贴板）",
      callback: () => copySelection(false),
    }),
    plugin.addCommand({
      id: "file-ops-cut-selection",
      name: "剪切所选文件（写入剪贴板）",
      callback: () => copySelection(true),
    }),
    plugin.addCommand({
      id: "file-ops-paste-files",
      name: "粘贴文件到所选文件夹",
      callback: () => pasteFiles(),
    }),
  ];

  const removeDragOut = installDragOut(plugin.app);
  document.addEventListener("mousedown", onPointerDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("paste", onPaste, true);

  return {
    dispose: () => {
      document.removeEventListener("mousedown", onPointerDown, true);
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
