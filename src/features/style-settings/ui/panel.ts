/** 自研样式设置面板：分组树、搜索过滤、错误展示、导入导出入口。 */
import { Setting, debounce, setIcon } from "obsidian";
import fuzzysort from "fuzzysort";
import type { CssVarValues, StyleSettingsStore } from "../core/manager";
import { label, localizedDescription, localizedTitle } from "../core/locale";
import { SettingType } from "../core/types";
import type { Heading, SettingValues, StyleIssue, StyleSection, StyleSetting } from "../core/types";
import { renderControl } from "./controls";
import { StyleSettingsExportModal, StyleSettingsImportModal } from "./import-export";

export interface PanelHost {
  store: StyleSettingsStore;
  app: import("obsidian").App;
  getCSSVar(id: string): CssVarValues;
  importValues(values: SettingValues): Promise<void> | void;
  openPaletteLab(): void;
  rerenderPanels(): void;
}

interface TreeNode {
  setting: StyleSetting;
  children: TreeNode[];
  parent?: TreeNode;
  collapsed: boolean;
  el?: HTMLElement;
  childEl?: HTMLElement;
  resultsEl?: HTMLElement;
}

function headingLevel(setting: StyleSetting): number {
  return setting.type === SettingType.HEADING ? (setting as Heading).level ?? 1 : 0;
}

function buildTree(section: StyleSection): TreeNode {
  const rootSetting: Heading = {
    id: section.id,
    type: SettingType.HEADING,
    title: section.name,
    level: 0,
    collapsed: section.collapsed ?? true,
    resetFn: () => {
      // 由渲染层注入，避免纯树结构依赖 store
    },
  };
  const root: TreeNode = { setting: rootSetting, children: [], collapsed: rootSetting.collapsed ?? true };
  let current = root;

  for (const setting of section.settings) {
    if (setting.type !== SettingType.HEADING) {
      current.children.push({ setting, children: [], parent: current, collapsed: false });
      continue;
    }
    const level = headingLevel(setting);
    const node: TreeNode = {
      setting,
      children: [],
      parent: current,
      collapsed: (setting as Heading).collapsed ?? true,
    };
    const currentLevel = headingLevel(current.setting);
    if (level > currentLevel) {
      current.children.push(node);
    } else {
      let parent = current;
      while (parent !== root && level <= headingLevel(parent.setting)) {
        parent = parent.parent ?? root;
      }
      node.parent = parent;
      parent.children.push(node);
    }
    current = node;
  }
  return root;
}

function matchText(setting: StyleSetting, query: string): boolean {
  if (!query) return true;
  const title = localizedTitle(setting);
  const description = localizedDescription(setting) ?? "";
  const score = (text: string): number => fuzzysort.single(query, text)?.score ?? Number.NEGATIVE_INFINITY;
  return score(title) > -100000 || score(description) > -100000;
}

export class StyleSettingsPanel {
  private sections: StyleSection[] = [];
  private issues: StyleIssue[] = [];
  private filterText = "";
  private trees: TreeNode[] = [];
  private readonly collapsedState = new Map<string, boolean>();

  constructor(
    private readonly containerEl: HTMLElement,
    private readonly host: PanelHost,
  ) {}

  setSettings(sections: StyleSection[], issues: StyleIssue[]): void {
    this.sections = sections;
    this.issues = issues;
    if (this.containerEl.parentNode) this.render();
  }

  rerender(): void {
    this.render();
  }

  private render(): void {
    this.containerEl.empty();
    this.trees = [];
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
    const list = this.containerEl.createDiv({ cls: "style-settings-list" });
    for (const section of this.sections) {
      const tree = buildTree(section);
      this.trees.push(tree);
      this.applyFilter(tree);
      this.renderNode(list, tree, section.id);
    }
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
    toolbar.controlEl.createEl("a", {
      cls: "obplugin-palette-lab-open",
      text: "配色实验室",
      href: "#",
    }).addEventListener("click", (event) => {
      event.preventDefault();
      this.host.openPaletteLab();
    });
    toolbar.addSearch((search) => {
      search.setPlaceholder(label("Search settings"));
      search.setValue(this.filterText);
      search.onChange(
        debounce((value: string) => {
          this.filterText = value;
          this.render();
        }, 250, true),
      );
    });
  }

  private applyFilter(node: TreeNode): number {
    if (!this.filterText) {
      node.collapsed = this.collapsedState.get(this.nodeKey(node)) ?? (node.setting as Heading).collapsed ?? true;
      for (const child of node.children) this.applyFilter(child);
      return node.children.length;
    }
    if (node.setting.type !== SettingType.HEADING) {
      return matchText(node.setting, this.filterText) ? 1 : 0;
    }
    let count = 0;
    for (const child of node.children) count += this.applyFilter(child);
    node.collapsed = count === 0;
    if (node.resultsEl) node.resultsEl.setText(`${count} ${label("Results")}`);
    return count;
  }

  private nodeKey(node: TreeNode): string {
    return `${node.setting.type}::${node.setting.id}`;
  }

  private renderNode(parent: HTMLElement, node: TreeNode, sectionId: string): void {
    if (node.setting.type !== SettingType.HEADING) {
      renderControl(parent, sectionId, node.setting, {
        store: this.host.store,
        getCSSVar: this.host.getCSSVar,
      });
      return;
    }

    const heading = node.setting as Heading;
    const row = new Setting(parent).setHeading();
    row.setClass("style-settings-heading");
    row.setName(localizedTitle(heading));
    row.setDesc(localizedDescription(heading) ?? "");
    row.settingEl.dataset.level = String(heading.level);
    row.settingEl.dataset.id = heading.id;

    const indicator = row.nameEl.createSpan({ cls: "style-settings-collapse-indicator" });
    setIcon(indicator, "right-triangle");
    node.resultsEl = row.nameEl.createSpan({ cls: "style-settings-filter-result-count" });
    node.el = row.settingEl;

    if (heading.resetFn) {
      row.addExtraButton((button) => {
        button.setIcon("reset");
        button.setTooltip("Reset all settings to default");
        button.onClick(() => {
          this.host.store.clearSection(sectionId);
          this.rerender();
        });
      });
    }
    row.addExtraButton((button) => {
      button.setIcon("install");
      button.setTooltip(label("Export"));
      button.extraSettingsEl.addEventListener("click", (event) => {
        event.stopPropagation();
        new StyleSettingsExportModal(
          this.host.app,
          localizedTitle(heading),
          this.host.store.getSectionValues(sectionId, this.collectIds(node)),
        ).open();
      });
    });

    row.settingEl.addEventListener("click", () => {
      node.collapsed = !node.collapsed;
      if (!this.filterText) this.collapsedState.set(this.nodeKey(node), node.collapsed);
      this.updateCollapsed(node);
    });

    node.childEl = parent.createDiv({ cls: "style-settings-container" });
    for (const child of node.children) this.renderNode(node.childEl, child, sectionId);
    this.updateCollapsed(node);
  }

  private collectIds(node: TreeNode): string[] {
    const ids: string[] = [];
    for (const child of node.children) {
      ids.push(child.setting.id);
      ids.push(...this.collectIds(child));
    }
    return ids;
  }

  private updateCollapsed(node: TreeNode): void {
    node.el?.toggleClass("is-collapsed", node.collapsed);
    if (node.childEl) node.childEl.style.display = node.collapsed ? "none" : "";
  }
}
