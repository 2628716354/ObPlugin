/**
 * 「悬浮编辑器」功能入口。
 *
 * 悬停双链时不再显示 Page Preview 的只读小窗，而是一个可编辑的悬浮窗口：
 * - 窗内是真实 MarkdownView（实时预览 / 阅读模式可切换），编辑会正常保存；
 * - 标题栏可拖动，右下角可缩放，支持钉住、停靠到工作区、关闭；
 * - 未钉住的窗口在指针离开、点击外部或按 Esc 时关闭，钉住后常驻。
 *
 * 实现依赖 Obsidian 内部接口：替换 Page Preview 的 `onLinkHover`，
 * 用 `WorkspaceSplit` + `createLeafInParent` 造一个不参与布局的真实 leaf。
 * 若某次升级后不再生效，关闭本功能即可完全退回原生行为。
 */
import { MarkdownView } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import {
  getPagePreviewPlugin,
  recyclePagePreview,
  type PagePreviewPluginLike,
} from "./internal";
import { HoverEditorManager } from "./manager";
import { hoverEditorSettingsCard } from "./settings-card";

import { Notice } from "../../core/ui/notice";
const OPEN_COMMAND = "hover-editor-open";
const CLOSE_COMMAND = "hover-editor-close-all";

type AnyFunction = (...args: unknown[]) => unknown;

function register(host: FeatureHost): FeatureRegistration {
  const manager = new HoverEditorManager(host);
  installHoverHook(host, manager);

  host.addCommand({
    id: OPEN_COMMAND,
    name: "悬浮编辑器：把当前笔记打开为悬浮窗",
    callback: () => {
      const view = host.app.workspace.getActiveViewOfType(MarkdownView);
      if (!view?.file) {
        new Notice("请先打开一篇笔记");
        return;
      }
      manager.openPinned(view.file);
    },
  });

  host.addCommand({
    id: CLOSE_COMMAND,
    name: "悬浮编辑器：关闭全部悬浮窗",
    callback: () => {
      void manager.closeAll();
    },
  });

  // Esc 关闭最上层窗口：仅在焦点位于某个悬浮窗内时接管，
  // 避免抢走命令面板、弹窗表单等其它地方的 Esc。
  host.scope.onDom(
    document,
    "keydown",
    (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (!manager.hasWindows) return;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !active.closest(".obplugin-hover-window")) return;
      event.preventDefault();
      event.stopPropagation();
      manager.closeTopmost();
    },
    true,
  );

  const deleted = host.app.vault.on("delete", (file) => manager.closeForPath(file.path));
  host.scope.cleanup(() => host.app.vault.offref(deleted));
  host.scope.cleanup(() => {
    void manager.closeAll();
  });

  return {
    dispose: () => {
      host.removeCommand(OPEN_COMMAND);
      host.removeCommand(CLOSE_COMMAND);
    },
  };
}

/**
 * 接管悬停：Page Preview 启用时替换它的 `onLinkHover`（并重载插件重新绑定回调），
 * 解析不了的目标继续调用原生实现；Page Preview 被禁用时直接监听 hover-link。
 */
function installHoverHook(host: FeatureHost, manager: HoverEditorManager): void {
  const pagePreview = getPagePreviewPlugin(host.app);
  const proto = pagePreview?.instance?.constructor?.prototype;
  const original = proto?.onLinkHover as AnyFunction | undefined;

  if (pagePreview?.enabled && proto && typeof original === "function") {
    const patched: AnyFunction = function (this: unknown, ...args: unknown[]) {
      const targetEl = args[1] as HTMLElement | undefined;
      const linkText = args[2] as string | undefined;
      // 文件列表等来源没有 sourcePath，交给 vault 根目录解析即可
      const sourcePath = (args[3] as string | undefined) ?? "";
      if (targetEl && linkText && manager.handleHover(targetEl, linkText, sourcePath)) {
        return;
      }
      return original.apply(this, args);
    };
    proto.onLinkHover = patched;
    recyclePagePreview(pagePreview);

    host.scope.cleanup(() => {
      proto.onLinkHover = original;
      recyclePagePreview(pagePreview as PagePreviewPluginLike);
    });
    return;
  }

  host.scope.onWorkspace("hover-link", (info) => {
    if (!info?.targetEl || !info.linktext) return;
    manager.handleHover(info.targetEl, info.linktext, info.sourcePath ?? "");
  });
}

export const hoverEditorFeature: FeatureModule = {
  id: "hover-editor",
  name: "悬浮编辑器",
  register,
  settingsCard: hoverEditorSettingsCard,
};
