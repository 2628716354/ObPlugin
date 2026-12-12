/**
 * 把 Vault 文件拖出 Obsidian 窗口（拖到资源管理器 / 聊天窗口 / 其他程序）。
 *
 * 浏览器自己的拖拽只带 text/plain 路径，系统不认，所以拖出必须由 Electron 主进程
 * 发起原生拖拽（webContents.startDrag）—— 且只能在 dragstart 那一瞬间决定，
 * 拖拽开始后无法再「转交给系统」。
 *
 * 因此这里的原则是**原生优先**：
 * - 直接拖：完全交给 Obsidian（拖到文件夹移动、拖到编辑器插入链接、拖拽排序…）
 * - 按住 Ctrl / Cmd 拖：不启动浏览器的拖拽，直接发起系统拖拽，用于拖出窗口
 *
 * 曾经试过「全部接管、再按落点决定」，会破坏 Obsidian 自己的拖放（文件移不进文件夹、
 * 编辑器不接收、还会因为拖拽状态残留把上一次的文件当成这次拖拽的源），已回退。
 */
import type { App } from "obsidian";
import { getNodeRequire } from "../../core/node";

/** 拖拽时跟随鼠标的小图标（1×1 透明 PNG，系统会显示文件自身的图标） */
const DRAG_ICON =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** 两次原生拖拽之间的最小间隔：避免拖拽还没结束时重复启动导致卡住 */
const DRAG_COOLDOWN_MS = 400;

/** 取 Electron 的 webContents（新旧两种 remote 入口都试） */
function currentWebContents(): any | null {
  const req = getNodeRequire();
  if (!req) return null;

  try {
    const remote = req("@electron/remote");
    if (remote?.getCurrentWebContents) return remote.getCurrentWebContents();
  } catch {
    /* 继续尝试旧入口 */
  }

  try {
    const electron = req("electron");
    if (electron?.remote?.getCurrentWebContents) return electron.remote.getCurrentWebContents();
  } catch {
    /* 两种方式都不可用 */
  }

  return null;
}

/** Vault 相对路径 → 磁盘绝对路径（移动端 / 非文件系统适配器返回 null） */
export function absoluteVaultPath(app: App, vaultPath: string): string | null {
  const adapter = app.vault.adapter as unknown as { getBasePath?: () => string };
  const base = typeof adapter.getBasePath === "function" ? adapter.getBasePath() : null;
  if (!base) return null;

  const req = getNodeRequire();
  if (!req) return null;
  try {
    return req("path").join(base, vaultPath);
  } catch {
    return null;
  }
}

/** 发起系统级拖拽；返回是否成功 */
function startNativeDrag(file: string, icon: string): boolean {
  const req = getNodeRequire();
  if (!req) return false;

  const contents = currentWebContents();
  if (!contents || typeof contents.startDrag !== "function") return false;

  try {
    const { nativeImage } = req("electron");
    const image = nativeImage?.createFromDataURL?.(icon);
    if (!image) return false;
    contents.startDrag({ file, icon: image });
    return true;
  } catch {
    return false;
  }
}

/**
 * 安装拖拽外发：返回卸载函数。
 * 只接管「按住 Ctrl / Cmd 拖文件列表里的文件」，其余拖拽保持 Obsidian 原行为。
 */
export function installDragOut(app: App): () => void {
  let lastDragAt = 0;

  const reset = (): void => {
    lastDragAt = Date.now();
  };

  /** 摘掉 Obsidian 拖拽时加在条目上的 is-being-dragged（它只靠 dragend 摘，不会自己消失） */
  const clearDragMarkers = (): void => {
    document
      .querySelectorAll(".is-being-dragged")
      .forEach((element) => element.classList.remove("is-being-dragged"));
  };

  const onDragStart = (event: DragEvent): void => {
    // 不带修饰键：完全交给 Obsidian（拖动排序 / 移动文件 / 插入链接）
    if (!event.ctrlKey && !event.metaKey) return;
    if (event.defaultPrevented) return;
    if (Date.now() - lastDragAt < DRAG_COOLDOWN_MS) return;

    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const title = target.closest<HTMLElement>(".nav-file-title");
    const path = title?.getAttribute("data-path");
    if (!path) return;

    const file = app.vault.getAbstractFileByPath(path);
    // 只要真实文件，文件夹不接管
    if (!file || Array.isArray((file as { children?: unknown }).children)) return;

    const absolute = absoluteVaultPath(app, file.path);
    if (!absolute) return;

    lastDragAt = Date.now();
    if (startNativeDrag(absolute, DRAG_ICON)) {
      // 放弃浏览器自己的拖拽，改由系统接管
      event.preventDefault();
      // 关键：必须把事件按住，不能让 Obsidian 自己的 dragstart 跑到。
      // Obsidian 的 dragManager 在 dragstart 里记下「正在拖哪个文件」，等 dragend 清掉；
      // 我们 preventDefault 后浏览器拖拽根本没开始，也就永远收不到 dragend ——
      // 那个文件会一直挂在它的拖拽状态里（文件列表里被加上 is-being-dragged，颜色变淡），
      // 下一次从系统拖文件进来时，Obsidian 会先把上一次的文件挪一次，挪完状态才被重置。
      event.stopPropagation();
      event.stopImmediatePropagation();
      // 兜底：系统拖拽已经结束，把可能残留的拖拽标记摘掉
      clearDragMarkers();
    }
  };

  document.addEventListener("dragstart", onDragStart, true);
  // 拖拽结束 / 中途取消都要解锁，否则下一次拖拽会被冷却判断挡掉
  document.addEventListener("dragend", reset, true);
  document.addEventListener("drop", reset, true);

  return () => {
    document.removeEventListener("dragstart", onDragStart, true);
    document.removeEventListener("dragend", reset, true);
    document.removeEventListener("drop", reset, true);
  };
}
