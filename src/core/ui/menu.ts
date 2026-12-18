/**
 * 自研轻量右键菜单（替代自建 `new Menu()`）。
 *
 * 只用于插件自己弹的菜单（例如对话消息的 ask / grill me 菜单）；
 * 挂到 Obsidian 原生文件菜单 / 编辑器菜单的项仍走 host 的 `Menu`，保持与宿主一致。
 */
import { setIcon } from "obsidian";

class MenuItem {
  title = "";
  icon = "";
  disabled = false;
  clickHandler: (() => void) | null = null;

  setTitle(title: string): this {
    this.title = title;
    return this;
  }

  setIcon(icon: string): this {
    this.icon = icon;
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    return this;
  }

  onClick(cb: () => void): this {
    this.clickHandler = cb;
    return this;
  }
}

function activeDocument(): Document | null {
  const scope = globalThis as { activeDocument?: Document; document?: Document };
  if (scope.activeDocument) return scope.activeDocument;
  if (scope.document) return scope.document;
  return null;
}

export class Menu {
  private readonly entries: Array<MenuItem | "separator"> = [];
  private menuEl: HTMLElement | null = null;
  private activeIndex = -1;
  private doc: Document | null = null;
  private cleanup: (() => void) | null = null;

  addItem(cb: (item: MenuItem) => void): this {
    const item = new MenuItem();
    cb(item);
    this.entries.push(item);
    return this;
  }

  addSeparator(): this {
    this.entries.push("separator");
    return this;
  }

  showAtMouseEvent(event: MouseEvent): this {
    event.preventDefault();
    event.stopPropagation();
    return this.showAtPosition(event.clientX, event.clientY, event.view?.document ?? activeDocument());
  }

  showAtPosition(x: number, y: number, doc: Document | null = activeDocument()): this {
    if (!doc || !doc.body) return this;
    this.close();
    this.doc = doc;
    const el = doc.createElement("div");
    el.className = "obplugin-menu";
    el.setAttribute("role", "menu");

    const selectable: HTMLElement[] = [];
    for (const entry of this.entries) {
      if (entry === "separator") {
        const sep = doc.createElement("div");
        sep.className = "obplugin-menu-separator";
        el.appendChild(sep);
        continue;
      }
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "obplugin-menu-item";
      button.setAttribute("role", "menuitem");
      if (entry.disabled) button.classList.add("is-disabled");
      if (entry.icon) {
        const icon = doc.createElement("span");
        icon.className = "obplugin-menu-item-icon";
        setIcon(icon, entry.icon);
        button.appendChild(icon);
      }
      const label = doc.createElement("span");
      label.className = "obplugin-menu-item-label";
      label.textContent = entry.title;
      button.appendChild(label);
      button.addEventListener("click", () => {
        if (entry.disabled) return;
        this.close();
        entry.clickHandler?.();
      });
      selectable.push(button);
      el.appendChild(button);
    }

    doc.body.appendChild(el);
    this.menuEl = el;
    this.activeIndex = -1;

    const rect = el.getBoundingClientRect();
    const view = doc.defaultView;
    const maxX = (view?.innerWidth ?? rect.right) - rect.width - 8;
    const maxY = (view?.innerHeight ?? rect.bottom) - rect.height - 8;
    el.style.left = `${Math.max(8, Math.min(x, maxX))}px`;
    el.style.top = `${Math.max(8, Math.min(y, maxY))}px`;

    const onPointerDown = (event: PointerEvent): void => {
      if (!el.contains(event.target as Node)) this.close();
    };
    const onKeydown = (event: KeyboardEvent): void => {
      const items = selectable.filter((item) => !item.classList.contains("is-disabled"));
      if (event.key === "Escape") {
        event.preventDefault();
        this.close();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (items.length === 0) return;
        const current = items.indexOf(selectable[this.activeIndex]);
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const next = current === -1 ? (delta > 0 ? 0 : items.length - 1) : (current + delta + items.length) % items.length;
        this.setActive(selectable.indexOf(items[next]));
        return;
      }
      if (event.key === "Enter") {
        const active = selectable[this.activeIndex];
        if (active && !active.classList.contains("is-disabled")) {
          event.preventDefault();
          active.click();
        }
      }
    };
    const onBlur = (): void => this.close();
    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("keydown", onKeydown, true);
    view?.addEventListener("blur", onBlur);
    this.cleanup = () => {
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("keydown", onKeydown, true);
      view?.removeEventListener("blur", onBlur);
    };
    return this;
  }

  close(): void {
    this.cleanup?.();
    this.cleanup = null;
    this.menuEl?.remove();
    this.menuEl = null;
    this.activeIndex = -1;
  }

  private setActive(index: number): void {
    if (!this.menuEl) return;
    this.activeIndex = index;
    const buttons = Array.from(this.menuEl.querySelectorAll<HTMLElement>(".obplugin-menu-item"));
    buttons.forEach((button, i) => button.classList.toggle("is-active", i === index));
    buttons[index]?.focus({ preventScroll: true });
  }
}
