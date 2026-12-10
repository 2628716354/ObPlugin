/**
 * 自研样式设置面板：按作用范围分成「界面 / 内容预览」两大块，组内紧凑参数网格，
 * 每项的说明与默认值收进 ⓘ 图标悬浮提示；搜索时忽略分类平铺全部结果。
 * 「整体配色」是第三块，把主题内置配色与我的方案放在同一层管理（见 palette-block）。
 */
import { Setting, debounce, setIcon } from "obsidian";
import fuzzysort from "fuzzysort";
import type { CssVarValues, StyleSettingsStore } from "../core/manager";
import { label, localizedDescription, localizedTitle } from "../core/locale";
import {
  groupSettingsByScope,
  type ScopeGroup,
  type SettingScope,
} from "../core/scope";
import { collectThemePalettes } from "../core/palettes";
import { SettingType } from "../core/types";
import type { SettingValues, StyleIssue, StyleSection, StyleSetting } from "../core/types";
import type { StyleScheme } from "../core/schemes";
import { hideTooltip } from "../../../core/ui/tooltip";
import { renderControl } from "./controls";
import { StyleSettingsExportModal, StyleSettingsImportModal } from "./import-export";
import { renderPaletteBody } from "./palette-block";

export interface PanelHost {
  store: StyleSettingsStore;
  app: import("obsidian").App;
  getCSSVar(id: string): CssVarValues;
  importValues(values: SettingValues): Promise<void> | void;
  rerenderPanels(): void;
  /** 打开「实时预览」弹窗（预览已从主弹窗里拆出去） */
  openPreview(sections: StyleSection[]): void;
  /** 用户保存的整体配色方案（一个方案一个文件，跨设备同步） */
  getSchemes(): readonly StyleScheme[];
  reloadSchemes(): Promise<void>;
  saveScheme(name: string): Promise<StyleScheme | null>;
  deleteScheme(id: string): Promise<void>;
  applyScheme(id: string): void;
}

const SCOPE_META: Record<SettingScope, { title: string; desc: string; icon: string }> = {
  interface: {
    title: "界面",
    desc: "背景 · 文字 · 侧栏等，影响整个 Obsidian",
    icon: "pane-layout",
  },
  content: {
    title: "内容预览",
    desc: "标题 · 高亮 · callout 等，在预览弹窗里可见",
    icon: "file-text",
  },
};

function matchText(setting: StyleSetting, query: string): boolean {
  if (!query) return true;
  const title = localizedTitle(setting);
  const description = localizedDescription(setting) ?? "";
  const score = (text: string): number => fuzzysort.single(query, text)?.score ?? Number.NEGATIVE_INFINITY;
  return score(title) > -100000 || score(description) > -100000;
}

function realSettings(settings: StyleSetting[]): StyleSetting[] {
  return settings.filter((s) => s.type !== SettingType.INFO_TEXT);
}

/** 搜索结果一次最多建这么多行；一个字能命中几百项，全建出来会拖死面板 */
const SEARCH_RENDER_LIMIT = 160;
/** 每个范围块一次只显示几组；Blue Topaz 有 50 多组、500 多项，全铺开必卡 */
const GROUPS_PER_PAGE = 5;

export class StyleSettingsPanel {
  private sections: StyleSection[] = [];
  private issues: StyleIssue[] = [];
  private filterText = "";
  private bodyEl: HTMLElement | null = null;
  private rendered = false;
  private renderFrame = 0;
  private readonly collapsedState = new Map<string, boolean>();
  /** 分页状态：翻页只替换这一块的内容，不重排整个面板 */
  private readonly pageState = new Map<SettingScope, number>();
  private readonly showAllState = new Map<SettingScope, boolean>();
  /** 面板重建时撤销上一轮的订阅（配色行的「当前」标记跟着值走，见 palette-block） */
  private disposers: Array<() => void> = [];

  constructor(
    private readonly containerEl: HTMLElement,
    private readonly host: PanelHost,
  ) {}

  setSettings(sections: StyleSection[], issues: StyleIssue[]): void {
    this.sections = sections;
    this.issues = issues;
    // 首次渲染必须同步完成：交给下一帧的话，一旦这一帧没跑到（弹窗被立刻关掉 /
    // 重复打开等边角情况）就会留下一个永远空白的面板。
    if (!this.rendered) {
      this.render();
      return;
    }
    this.scheduleRender();
  }

  rerender(): void {
    this.scheduleRender();
  }

  /** 已经渲染过时，后续更新合并到下一帧，避免阻塞点击等交互回调。 */
  private scheduleRender(): void {
    if (this.renderFrame) return;
    // 必须用面板自己所在窗口的 rAF：弹窗开在 popout 时，主窗口可能被遮挡而暂停
    // 渲染，挂在主窗口上的回调就永远不跑（表现为整个面板空白）。
    const win = this.containerEl.ownerDocument.defaultView;
    if (!win) {
      this.render();
      return;
    }
    this.renderFrame = win.requestAnimationFrame(() => {
      this.renderFrame = 0;
      this.render();
    });
  }

  /** 弹窗关闭时调用：撤销未执行的重渲染，避免往已销毁的 DOM 里写。 */
  dispose(): void {
    if (this.renderFrame) {
      const win = this.containerEl.ownerDocument.defaultView;
      win?.cancelAnimationFrame(this.renderFrame);
    }
    this.renderFrame = 0;
    this.rendered = false;
    this.disposeSubscriptions();
  }

  private disposeSubscriptions(): void {
    for (const dispose of this.disposers.splice(0)) dispose();
  }

  private render(): void {
    this.rendered = true;
    // 重渲染会把正在悬停的节点换掉，pointerleave 不会触发，先收起提示
    hideTooltip(this.containerEl.ownerDocument);
    this.disposeSubscriptions();
    this.containerEl.empty();
    this.bodyEl = null;
    this.renderIssues();

    if (!this.sections.length) {
      this.containerEl.createDiv({ cls: "style-settings-empty" }, (wrapper) => {
        wrapper.createDiv({ cls: "style-settings-empty-name", text: label("No style settings found") });
        wrapper.createDiv({ cls: "style-settings-empty-desc" }).appendText(
          "主题或 CSS 片段中声明的 @settings 会显示在这里。",
        );
      });
      return;
    }

    this.renderToolbar();
    this.bodyEl = this.containerEl.createDiv({ cls: "obplugin-scope-list" });
    this.renderBody();
  }

  /** 只重渲染结果区，搜索框不被销毁，避免每次输入都失焦。 */
  private renderBody(): void {
    const list = this.bodyEl;
    if (!list) return;
    this.disposeSubscriptions();
    list.empty();
    // 先在离屏节点里拼好再一次性挂上：几百个控件逐个 append 到已上屏的滚动区，
    // 每加一个都会触发一次样式重算，打开弹窗时肉眼可见地卡。
    const staging = this.containerEl.ownerDocument.createElement("div");
    if (this.filterText) {
      this.renderSearchResults(staging);
    } else {
      // 整体配色放最上面：先挑一套整体外观，再往下微调具体项
      this.renderPaletteBlock(staging);
      const grouped = groupSettingsByScope(this.sections);
      for (const scope of ["interface", "content"] as const) {
        this.renderScopeBlock(staging, scope, grouped[scope]);
      }
    }
    list.append(...Array.from(staging.children));
  }

  private renderIssues(): void {
    const errors = this.issues.filter((issue) => (issue.severity ?? "error") === "error");
    const warnings = this.issues.filter((issue) => issue.severity === "warning");
    for (const issue of errors) {
      this.containerEl.createDiv({ cls: "style-settings-error" }, (wrapper) => {
        wrapper.createDiv({ cls: "style-settings-error-name", text: `Error: ${issue.name}` });
        wrapper.createDiv({ cls: "style-settings-error-desc", text: issue.message });
      });
    }
    if (!warnings.length) return;

    const grouped = new Map<string, number>();
    for (const issue of warnings) {
      const key = `${issue.name}\u0000${issue.message}`;
      grouped.set(key, (grouped.get(key) ?? 0) + 1);
    }
    const details = this.containerEl.createEl("details", { cls: "style-settings-warnings" });
    details.createEl("summary", {
      cls: "style-settings-warnings-summary",
      text: `${grouped.size} 条配置提示（已自动修正，不影响使用）`,
    });
    for (const [key, count] of grouped) {
      const [name, message] = key.split("\u0000");
      details.createDiv({
        cls: "style-settings-warning",
        text: `${name}：${message}${count > 1 ? ` ×${count}` : ""}`,
      });
    }
  }

  private renderToolbar(): void {
    const toolbar = new Setting(this.containerEl);
    toolbar.setClass("obplugin-scope-toolbar");

    // 「预览」：打开独立的预览弹窗（主弹窗现在只有配置项，腾出整屏宽度给列表）
    const previewLink = toolbar.controlEl.createEl("a", {
      cls: "style-settings-preview-link",
      href: "#",
    });
    setIcon(previewLink.createSpan({ cls: "style-settings-preview-icon" }), "eye");
    previewLink.createSpan({ cls: "style-settings-preview-text", text: "预览" });
    previewLink.addEventListener("click", (event) => {
      event.preventDefault();
      this.host.openPreview(this.sections);
    });

    // 「配色」不再是单独弹窗：整体配色已是首页的一块卡片（renderPaletteBlock）

    toolbar.controlEl.createEl("a", {
      cls: "style-settings-import",
      text: label("Import"),
      href: "#",
    }).addEventListener("click", (event) => {
      event.preventDefault();
      new StyleSettingsImportModal(this.host.app, (values) => this.host.importValues(values)).open();
    });
    toolbar.controlEl.createEl("a", {
      cls: "style-settings-export",
      text: label("Export"),
      href: "#",
    }).addEventListener("click", (event) => {
      event.preventDefault();
      new StyleSettingsExportModal(this.host.app, "All settings", this.host.store.values).open();
    });
    toolbar.addSearch((search) => {
      search.setPlaceholder(label("Search settings"));
      search.setValue(this.filterText);
      search.onChange(
        debounce((value: string) => {
          this.filterText = value;
          this.renderBody();
        }, 250, true),
      );
    });
  }

  /**
   * 卡片外壳：图标 + 标题 + 说明 + 数量 + 折叠。三大块（整体配色 / 界面 / 内容预览）
   * 共用，返回可挂内容的 body。
   */
  private createBlock(
    parent: HTMLElement,
    options: { scope: string; icon: string; title: string; desc: string; count: string },
  ): HTMLElement {
    const block = parent.createDiv({ cls: "obplugin-scope-block" });
    block.dataset.scope = options.scope;

    const head = block.createDiv({ cls: "obplugin-scope-head" });
    const icon = head.createSpan({ cls: "obplugin-scope-icon" });
    setIcon(icon, options.icon);
    const titles = head.createDiv({ cls: "obplugin-scope-titles" });
    titles.createDiv({ cls: "obplugin-scope-title", text: options.title });
    titles.createDiv({ cls: "obplugin-scope-desc", text: options.desc });
    head.createSpan({ cls: "obplugin-scope-count", text: options.count });
    const chevron = head.createSpan({ cls: "obplugin-scope-chevron" });
    setIcon(chevron, "chevron-down");

    const body = block.createDiv({ cls: "obplugin-scope-body" });
    const key = `scope::${options.scope}`;
    let collapsed = this.collapsedState.get(key) ?? false;
    const apply = (): void => {
      block.toggleClass("is-collapsed", collapsed);
    };
    head.addEventListener("click", () => {
      collapsed = !collapsed;
      this.collapsedState.set(key, collapsed);
      apply();
    });
    apply();
    return body;
  }

  /** 整体配色：主题内置下拉选项与我的方案，同一份列表（不放搜索里，避免重复列出） */
  private renderPaletteBlock(parent: HTMLElement): void {
    const schemes = this.host.getSchemes();
    const themeCount = collectThemePalettes(this.sections).length;
    const body = this.createBlock(parent, {
      scope: "palette",
      icon: "palette",
      title: "整体配色",
      desc: schemes.length
        ? `我的 ${schemes.length} 套 · 主题 ${themeCount} 套`
        : `主题内置 ${themeCount} 套，还没存过自己的`,
      count: `${schemes.length + themeCount} 套`,
    });
    this.disposers.push(renderPaletteBody(body, this.sections, this.host));
  }

  private renderScopeBlock(
    parent: HTMLElement,
    scope: SettingScope,
    groups: ScopeGroup[],
  ): void {
    const meta = SCOPE_META[scope];
    const count = groups.reduce((total, group) => total + realSettings(group.settings).length, 0);
    const totalPages = Math.max(1, Math.ceil(groups.length / GROUPS_PER_PAGE));
    const body = this.createBlock(parent, {
      scope,
      icon: meta.icon,
      title: meta.title,
      desc: meta.desc,
      count: `${count} 项 · ${groups.length} 组`,
    });

    if (!groups.length) {
      body.createDiv({ cls: "obplugin-scope-empty", text: "当前主题没有这类配置项" });
      return;
    }

    // 只替换这一块的正文：翻页不重排整个面板，也不会让另外两块闪一下。
    // 不用 IntersectionObserver 自动挂拆 —— 那样在真实 Obsidian 里会打乱折叠、
    // 滚动时控件闪烁（v1.40.2/1.40.3 的教训）。翻页一律由用户显式触发。
    const paint = (): void => {
      body.empty();
      hideTooltip(this.containerEl.ownerDocument);
      const all = this.showAllState.get(scope) ?? false;
      const page = Math.min(this.pageState.get(scope) ?? 0, totalPages - 1);
      const visible = all
        ? groups
        : groups.slice(page * GROUPS_PER_PAGE, (page + 1) * GROUPS_PER_PAGE);
      for (const group of visible) this.renderGroup(body, group);

      if (groups.length <= GROUPS_PER_PAGE) return;
      const pager = body.createDiv({ cls: "obplugin-scope-pager" });
      const prev = pager.createEl("button", { text: "上一组" });
      prev.disabled = all || page === 0;
      prev.addEventListener("click", () => {
        this.pageState.set(scope, Math.max(0, page - 1));
        paint();
      });
      pager.createSpan({
        cls: "obplugin-scope-pager-info",
        text: all
          ? `全部 ${groups.length} 组`
          : `第 ${page + 1} / ${totalPages} 组`,
      });
      const next = pager.createEl("button", { text: "下一组" });
      next.disabled = all || page >= totalPages - 1;
      next.addEventListener("click", () => {
        this.pageState.set(scope, Math.min(totalPages - 1, page + 1));
        paint();
      });
      const toggle = pager.createEl("button", { text: all ? "收起分页" : "全部显示" });
      toggle.addEventListener("click", () => {
        this.showAllState.set(scope, !all);
        paint();
      });
    };
    paint();
  }

  private renderGroup(parent: HTMLElement, group: ScopeGroup): void {
    const wrapper = parent.createDiv({ cls: "obplugin-scope-group" });
    const head = wrapper.createDiv({ cls: "obplugin-scope-group-head" });
    const arrow = head.createSpan({ cls: "obplugin-scope-group-arrow" });
    setIcon(arrow, "right-triangle");

    const lastHeading = group.headings[group.headings.length - 1];
    const name = lastHeading
      ? localizedTitle(lastHeading)
      : (group.headingPath[group.headingPath.length - 1] || group.sectionName);
    head.createSpan({ cls: "obplugin-scope-group-name", text: name });
    if (group.headingPath.length) {
      head.createSpan({ cls: "obplugin-scope-group-from", text: group.sectionName });
    }
    head.createSpan({
      cls: "obplugin-scope-group-count",
      text: `${realSettings(group.settings).length}`,
    });

    const body = wrapper.createDiv({ cls: "obplugin-scope-group-body" });
    const key = `group::${group.key}`;
    let collapsed = this.collapsedState.get(key) ?? false;
    const apply = (): void => {
      wrapper.toggleClass("is-collapsed", collapsed);
    };
    head.addEventListener("click", () => {
      collapsed = !collapsed;
      this.collapsedState.set(key, collapsed);
      apply();
    });

    // 控件一次性建好。试过按视口惰性挂载（IntersectionObserver），在真实
    // Obsidian + 大主题下会打乱折叠状态、滚动时控件闪烁，已撤掉。
    const grid = body.createDiv({ cls: "obplugin-scope-grid" });
    for (const setting of group.settings) {
      this.renderSetting(grid, group.sectionId, setting);
    }
    apply();
  }

  /** 搜索结果：忽略两大块分类，按来源主题平铺全部匹配项。 */
  private renderSearchResults(parent: HTMLElement): void {
    const block = parent.createDiv({ cls: "obplugin-scope-block obplugin-scope-search" });
    const head = block.createDiv({ cls: "obplugin-scope-head" });
    const icon = head.createSpan({ cls: "obplugin-scope-icon" });
    setIcon(icon, "search");
    const titles = head.createDiv({ cls: "obplugin-scope-titles" });
    titles.createDiv({ cls: "obplugin-scope-title", text: "搜索结果" });
    titles.createDiv({ cls: "obplugin-scope-desc", text: "忽略分类，列出全部匹配的配置项" });
    const body = block.createDiv({ cls: "obplugin-scope-body" });

    let total = 0;
    let shown = 0;
    for (const section of this.sections) {
      const matched = section.settings.filter(
        (s) => s.type !== SettingType.HEADING && matchText(s, this.filterText),
      );
      if (!matched.length) continue;
      total += matched.length;
      if (shown >= SEARCH_RENDER_LIMIT) continue;

      const wrapper = body.createDiv({ cls: "obplugin-scope-group" });
      const groupHead = wrapper.createDiv({ cls: "obplugin-scope-group-head" });
      groupHead.createSpan({ cls: "obplugin-scope-group-name", text: section.name });
      groupHead.createSpan({ cls: "obplugin-scope-group-count", text: `${matched.length}` });
      const grid = wrapper.createDiv({ cls: "obplugin-scope-group-body" })
        .createDiv({ cls: "obplugin-scope-grid" });
      for (const setting of matched) {
        if (shown >= SEARCH_RENDER_LIMIT) break;
        this.renderSetting(grid, section.id, setting);
        shown += 1;
      }
    }
    if (!total) {
      body.createDiv({ cls: "obplugin-scope-empty", text: "没有匹配的配置项" });
    } else if (shown < total) {
      // 一个字的查询能命中几百项，全建出来会把面板拖死；提示继续输入即可
      body.createDiv({
        cls: "obplugin-scope-empty",
        text: `匹配 ${total} 项，先显示前 ${shown} 项。再输入几个字可以缩小范围。`,
      });
    }
    head.createSpan({ cls: "obplugin-scope-count", text: `${total} 项` });
  }

  private renderSetting(parent: HTMLElement, sectionId: string, setting: StyleSetting): void {
    renderControl(parent, sectionId, setting, {
      store: this.host.store,
      getCSSVar: this.host.getCSSVar,
      compact: true,
      schemes: this.host.getSchemes(),
      applyScheme: (id) => this.host.applyScheme(id),
    });
  }
}
