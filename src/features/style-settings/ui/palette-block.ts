/**
 * 「整体配色」卡片内容：主题内置配色与我的方案分成两个 tab。
 *
 * 主题自带的那十几套只在 CSS 里（主题一升级就变），我的方案是 JSON 文件；用户视角
 * 都是「选一套整体外观」，但来源完全不同，所以分两页查看，顶部保存区保持冻结：
 * - 主题项：应用 = 只写「整体配色」这一个开关；「存为我的」= 应用后再快照成 JSON。
 * - 我的方案：应用 = 整批覆盖全部设置值；删除要点两次。
 */
import { App, Notice, Setting, setIcon } from "obsidian";
import type { StyleSettingsStore } from "../core/manager";
import type { StyleSection } from "../core/types";
import { findSchemeForValues, type StyleScheme } from "../core/schemes";
import {
  isThemePaletteActive,
  paletteEntries,
  type PaletteEntry,
  type PaletteSource,
} from "../core/palettes";

export interface PaletteHost {
  app: App;
  store: StyleSettingsStore;
  getSchemes(): readonly StyleScheme[];
  /** 重读方案目录：另一台机器同步过来的方案不用重启就能看到 */
  reloadSchemes(): Promise<void>;
  saveScheme(name: string): Promise<StyleScheme | null>;
  deleteScheme(id: string): Promise<void>;
  applyScheme(id: string): void;
  /** 应用设置值之后，让所有面板（含主题「整体配色」下拉）回显新值 */
  rerenderPanels(): void;
}

interface PaletteRow {
  entry: PaletteEntry;
  el: HTMLElement;
}

type PaletteTab = Extract<PaletteSource, "custom" | "theme">;

const TAB_LABEL: Record<PaletteTab, string> = {
  custom: "我的方案",
  theme: "主题配色",
};

const EMPTY_TEXT: Record<PaletteTab, string> = {
  custom: "还没有保存过配色方案。调好外观后在上面存一套即可。",
  theme: "当前主题没有「整体配色」下拉。",
};

const SOURCE_TAG: Record<PaletteSource, string> = {
  theme: "主题",
  custom: "我的",
};

function formatDate(timestamp: number): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function describe(entry: PaletteEntry): string {
  if (entry.source === "custom") {
    const count = entry.values ? Object.keys(entry.values).length : 0;
    return [`${count} 项设置`, formatDate(entry.createdAt ?? 0)].filter(Boolean).join(" · ");
  }
  const kind = entry.setting?.kind === "variable" ? "变量值" : "类名";
  const value = entry.setting?.value ?? "";
  return [`${kind} ${value}`, entry.from].filter(Boolean).join(" · ");
}

/**
 * 渲染卡片主体，返回取消订阅的函数。
 *
 * 订阅 store 是为了让行上的「当前」标记跟着值走：面板不会为每一次输入重排（那是
 * 性能红线），但用户在别处改一项之后，这里必须立刻不再是「当前」。
 * 顶部保存区 + tab 栏放在 `.obplugin-palette-frozen` 里滚动时固定，只有列表滚动。
 */
export function renderPaletteBody(
  body: HTMLElement,
  sections: StyleSection[],
  host: PaletteHost,
): () => void {
  const frozen = body.createDiv({ cls: "obplugin-palette-frozen" });
  const create = frozen.createDiv({ cls: "obplugin-palette-create" });
  const input = create.createEl("input", {
    type: "text",
    attr: { placeholder: "给这套配色起个名字", spellcheck: "false" },
  });
  const saveButton = create.createEl("button", { cls: "mod-cta", text: "保存当前配色" });
  frozen.createDiv({
    cls: "obplugin-palette-hint",
    text: "「我的」方案把全部设置整批换掉；「主题」配色只切「整体配色」这一个开关。",
  });

  const tabsEl = frozen.createDiv({
    cls: "obplugin-palette-tabs",
    attr: { role: "tablist" },
  });
  const tabButtons = {} as Record<PaletteTab, HTMLButtonElement>;
  for (const tab of ["custom", "theme"] as const) {
    const button = tabsEl.createEl("button", {
      cls: "obplugin-palette-tab",
      attr: { type: "button", role: "tab" },
    });
    button.createSpan({ text: TAB_LABEL[tab] });
    button.createSpan({ cls: "obplugin-palette-tab-count", text: "0" });
    tabButtons[tab] = button;
  }

  const list = body.createDiv({ cls: "obplugin-palette-list" });
  let rows: PaletteRow[] = [];
  let activeTab: PaletteTab = "custom";

  const updateActive = (): void => {
    const activeCustom = findSchemeForValues(host.store.values, host.getSchemes());
    for (const row of rows) {
      const active =
        row.entry.source === "custom"
          ? activeCustom?.id === row.entry.id
          : isThemePaletteActive(row.entry, host.store.values, activeCustom?.id ?? null);
      row.el.toggleClass("is-active", active);
    }
  };

  const updateTabs = (): void => {
    const counts: Record<PaletteTab, number> = { custom: 0, theme: 0 };
    for (const entry of paletteEntries(sections, host.getSchemes())) counts[entry.source] += 1;
    for (const tab of ["custom", "theme"] as const) {
      const button = tabButtons[tab];
      button.classList.toggle("is-active", tab === activeTab);
      button.setAttribute("aria-selected", String(tab === activeTab));
      const count = button.querySelector<HTMLElement>(".obplugin-palette-tab-count");
      if (count) count.textContent = String(counts[tab]);
    }
  };

  // 全局面板重排会换掉这棵子树，异步回来的刷新要确认节点还在文档里
  const refresh = (): void => {
    if (list.isConnected) paint();
  };

  const paint = (): void => {
    rows = renderList(list, sections, host, refresh, activeTab);
    updateActive();
    updateTabs();
  };

  const switchTab = (tab: PaletteTab): void => {
    if (activeTab === tab) return;
    activeTab = tab;
    list.scrollTop = 0;
    paint();
  };

  for (const tab of ["custom", "theme"] as const) {
    tabButtons[tab].addEventListener("click", () => switchTab(tab));
  }

  const save = (): void => {
    void (async () => {
      const scheme = await host.saveScheme(input.value);
      if (!scheme) {
        new Notice("当前还没有任何调整过的样式设置，先改几项再保存", 4000);
        return;
      }
      input.value = "";
      new Notice(`已保存配色方案「${scheme.name}」，可在「整体配色」里选择`, 4000);
      // saveScheme 内部会重排主面板（下拉里的 🎨 选项要跟着更新）；弹窗是独立
      // DOM，这里要自己重画一次，新方案才会出现在「我的方案」tab 并更新计数。
      refresh();
    })();
  };

  saveButton.addEventListener("click", save);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      // 中文方案名选字时按 Enter 是确认候选，不能保存
      if (event.isComposing || event.keyCode === 229) return;
      save();
    }
  });

  paint();
  // 另一台机器同步过来的方案不用重启：打开面板时重读一次目录
  void host.reloadSchemes().then(refresh);

  return host.store.subscribe(updateActive);
}

function renderList(
  list: HTMLElement,
  sections: StyleSection[],
  host: PaletteHost,
  refresh: () => void,
  activeTab: PaletteTab,
): PaletteRow[] {
  list.empty();
  const entries = paletteEntries(sections, host.getSchemes()).filter(
    (entry) => entry.source === activeTab,
  );

  if (!entries.length) {
    list.createDiv({ cls: "obplugin-palette-empty", text: EMPTY_TEXT[activeTab] });
    return [];
  }

  const rows: PaletteRow[] = [];
  for (const entry of entries) {
    const row = new Setting(list).setName(entry.name).setDesc(describe(entry));
    row.settingEl.addClass("obplugin-palette-row");
    row.settingEl.dataset.source = entry.source;
    rows.push({ entry, el: row.settingEl });

    row.nameEl.createSpan({
      cls: `obplugin-palette-tag obplugin-palette-tag--${entry.source}`,
      text: SOURCE_TAG[entry.source],
    });
    // 始终建出来（CSS 只在 .is-active 时显示）：这样标记可以随值变化轻量切换
    const check = row.nameEl.createSpan({ cls: "obplugin-palette-active" });
    setIcon(check, "check");
    check.setAttribute("aria-label", "当前使用中");

    row.addButton((button) => {
      button.setButtonText("应用");
      button.onClick(() => {
        if (entry.source === "custom") {
          host.applyScheme(entry.id);
          return;
        }
        const target = entry.setting;
        if (!target) return;
        host.store.set(target.sectionId, target.settingId, target.value);
        host.rerenderPanels();
      });
    });

    if (entry.source === "theme") {
      row.addButton((button) => {
        button.setButtonText("存为我的");
        button.onClick(() => {
          void (async () => {
            const target = entry.setting;
            if (!target) return;
            // 先切到这套主题配色再整体快照：存下来的是「它 + 我另外调过的项」
            host.store.set(target.sectionId, target.settingId, target.value);
            const scheme = await host.saveScheme(entry.name);
            host.rerenderPanels();
            if (scheme) {
              new Notice(`已存为我的方案「${scheme.name}」，可以对它继续微调`, 4000);
            }
          })();
        });
      });
      continue;
    }

    row.addButton((button) => {
      button.setButtonText("删除").setClass("mod-warning");
      button.onClick(() => {
        if (button.buttonEl.dataset.confirm !== "1") {
          button.buttonEl.dataset.confirm = "1";
          button.setButtonText("确认删除");
          window.setTimeout(() => {
            if (!button.buttonEl.isConnected) return;
            button.buttonEl.dataset.confirm = "";
            button.setButtonText("删除");
          }, 3000);
          return;
        }
        void host.deleteScheme(entry.id).then(refresh);
      });
    });
  }
  return rows;
}
