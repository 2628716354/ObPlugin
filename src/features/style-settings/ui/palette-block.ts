/**
 * 「整体配色」卡片内容：主题内置配色与我的方案分成两个 tab。
 *
 * 主题自带的那十几套只在 CSS 里（主题一升级就变），我的方案是 JSON 文件；用户视角
 * 都是「选一套整体外观」，但来源完全不同，所以分两页查看，顶部保存区保持冻结：
 * - 主题项：应用 = 只写「整体配色」这一个开关；「存为我的」= 应用后再快照成 JSON。
 * - 我的方案：应用 = 整批覆盖全部设置值；修改 = 直接改 JSON；删除要点两次。
 */
import { App, Notice, Setting, setIcon } from "obsidian";
import type { StyleSettingsStore } from "../core/manager";
import type { SettingValues, StyleSection } from "../core/types";
import { collectThemeKeys } from "../core/keys";
import { findSchemeForValues, type StyleScheme } from "../core/schemes";
import {
  isThemePaletteActive,
  paletteEntries,
  type PaletteEntry,
  type PaletteSource,
} from "../core/palettes";
import { attachTooltip } from "../../../core/ui/tooltip";
import { SchemeEditModal } from "./scheme-edit-modal";
import { ThemeKeysModal } from "./keys-modal";

export interface PaletteHost {
  app: App;
  store: StyleSettingsStore;
  getSchemes(): readonly StyleScheme[];
  /** 重读方案目录：另一台机器同步过来的方案不用重启就能看到 */
  reloadSchemes(): Promise<void>;
  saveScheme(name: string): Promise<StyleScheme | null>;
  /** 用外部快照新建方案（AI 生成 / 导入的 JSON） */
  createScheme(name: string, values: SettingValues): Promise<StyleScheme | null>;
  updateScheme(id: string, name: string, values: SettingValues): Promise<StyleScheme | null>;
  deleteScheme(id: string): Promise<void>;
  applyScheme(id: string): void;
  /** 应用设置值之后，让所有面板（含主题「整体配色」下拉）回显新值 */
  rerenderPanels(): void;
}

interface PaletteRow {
  entry: PaletteEntry;
  el: HTMLElement;
  /** 行尾「应用」按钮：当前方案切换时同步按下态与配色 */
  apply?: HTMLButtonElement;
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

/** 行尾图标按钮：统一走共享即时提示，不用 Obsidian 的 `title` / `aria-label` */
function iconButton(
  row: Setting,
  icon: string,
  tip: string,
  onClick: () => void,
  className = "",
): HTMLButtonElement {
  const button = row.controlEl.createEl("button", {
    cls: ["clickable-icon", "obplugin-palette-icon", className].filter(Boolean).join(" "),
    attr: { type: "button" },
  });
  setIcon(button, icon);
  attachTooltip(button, tip);
  button.addEventListener("click", (event) => {
    event.preventDefault();
    onClick();
  });
  return button;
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
  // 顶部保存也用图标（＋），文字走即时提示与隐藏可读文本，避免按钮把输入行撑宽
  const saveButton = create.createEl("button", {
    cls: "clickable-icon mod-cta obplugin-palette-save",
    attr: { type: "button" },
  });
  setIcon(saveButton, "plus");
  saveButton.createSpan({ cls: "obplugin-sr-only", text: "保存当前配色" });
  attachTooltip(saveButton, "保存当前配色");
  // 说明文字收进 tab 栏的即时提示：那一行把冻结区撑高，滚动时正好压住第一行
  // tabs 外面再包一行，右侧放「当前主题 Key」入口：role=tablist 里不能塞非 tab 按钮
  const tabsRow = frozen.createDiv({ cls: "obplugin-palette-tabs-row" });
  const tabsEl = tabsRow.createDiv({
    cls: "obplugin-palette-tabs",
    attr: { role: "tablist" },
  });
  attachTooltip(
    tabsEl,
    "「我的方案」整批替换全部设置；「主题配色」只切「整体配色」这一个开关。",
  );
  const keysButton = tabsRow.createEl("button", {
    cls: "clickable-icon obplugin-palette-keys",
    attr: { type: "button" },
  });
  setIcon(keysButton, "key");
  keysButton.createSpan({ cls: "obplugin-sr-only", text: "查看当前主题的 Key 清单" });
  attachTooltip(keysButton, "查看当前主题的全部 Key（整段复制给 AI 生成配色）");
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
      row.apply?.setAttribute("aria-pressed", String(active));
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

  // 主题可能写了 scroll-behavior:smooth，直接赋值 scrollTop 会「慢慢滚回顶部」，
  // 截图里就是切 tab 后第一行还被切掉、只露出一行说明。临时压成 auto 再归零。
  // 同时关掉滚动锚定，避免换掉整棵列表后浏览器又按旧行把位置调回去。
  const resetListScroll = (): void => {
    const previous = list.style.getPropertyValue("scroll-behavior");
    const priority = list.style.getPropertyPriority("scroll-behavior");
    list.style.setProperty("scroll-behavior", "auto", "important");
    list.scrollTop = 0;
    if (previous) list.style.setProperty("scroll-behavior", previous, priority);
    else list.style.removeProperty("scroll-behavior");
  };

  // 全局面板重排会换掉这棵子树，异步回来的刷新要确认节点还在文档里
  const refresh = (): void => {
    if (list.isConnected) paint();
  };

  const paint = (): void => {
    // 重画会换掉所有行；旧 scrollTop 会让第一行顶在冻结区下面被切掉
    resetListScroll();
    rows = renderList(list, sections, host, refresh, activeTab);
    updateActive();
    updateTabs();
    // 新行插入后浏览器仍可能按滚动锚定修正一次，落帧后再钉回顶部
    resetListScroll();
  };

  const switchTab = (tab: PaletteTab): void => {
    if (activeTab === tab) return;
    activeTab = tab;
    paint();
    const win = list.ownerDocument.defaultView;
    win?.requestAnimationFrame(() => {
      if (list.isConnected) resetListScroll();
    });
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

  keysButton.addEventListener("click", () => {
    const values = { ...host.store.values };
    new ThemeKeysModal(host.app, sections, values, {
      knownKeys: new Set(collectThemeKeys(sections, values).map((entry) => entry.key)),
      createScheme: (name, next) => host.createScheme(name, next),
      refresh,
    }).open();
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
    const rowRef: PaletteRow = { entry, el: row.settingEl };
    rows.push(rowRef);

    row.nameEl.createSpan({
      cls: `obplugin-palette-tag obplugin-palette-tag--${entry.source}`,
      text: SOURCE_TAG[entry.source],
    });
    // 始终建出来（CSS 只在 .is-active 时显示）：这样标记可以随值变化轻量切换
    const check = row.nameEl.createSpan({ cls: "obplugin-palette-active" });
    setIcon(check, "check");
    attachTooltip(check, "当前使用中");

    if (entry.source === "theme") {
      rowRef.apply = iconButton(
        row,
        "check",
        "应用这套主题配色（只改整体配色）",
        () => {
          const target = entry.setting;
          if (!target) return;
          host.store.set(target.sectionId, target.settingId, target.value);
          host.rerenderPanels();
        },
        "obplugin-palette-apply",
      );
      iconButton(row, "plus", "存为我的方案（连同当前其它设置一起快照）", () => {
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
      continue;
    }

    const scheme = host.getSchemes().find((item) => item.id === entry.id);
    if (scheme) {
      iconButton(row, "pencil", "修改方案（可编辑 JSON 快照）", () => {
        new SchemeEditModal(
          host.app,
          scheme,
          host,
          row.settingEl.classList.contains("is-active"),
          refresh,
        ).open();
      });
    }
    rowRef.apply = iconButton(
      row,
      "check",
      "应用整套配色",
      () => host.applyScheme(entry.id),
      "obplugin-palette-apply",
    );

    const remove = iconButton(row, "trash", "删除方案（需点两次确认）", () => {
      if (remove.dataset.confirm !== "1") {
        remove.dataset.confirm = "1";
        setIcon(remove, "alert-triangle");
        remove.addClass("is-confirm");
        attachTooltip(remove, "再次点击确认删除");
        window.setTimeout(() => {
          if (!remove.isConnected) return;
          remove.dataset.confirm = "";
          setIcon(remove, "trash");
          remove.removeClass("is-confirm");
          attachTooltip(remove, "删除方案（需点两次确认）");
        }, 3000);
        return;
      }
      void host.deleteScheme(entry.id).then(refresh);
    });
  }
  return rows;
}
