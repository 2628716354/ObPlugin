/**
 * 设置面板：Alpine.js（CSP 构建）管理交互状态。
 * 状态方法只调插件实例的设置/更新接口，不在这里放网络与渲染逻辑。
 */
import { App, PluginSettingTab } from "obsidian";
import Alpine from "@alpinejs/csp";
import type ObPluginPlugin from "../../main";
import type { FeatureModule } from "../feature";
import { attachTooltip, enhanceTooltips, hideTooltip } from "../ui/tooltip";
import { capabilitySummary } from "../capabilities";
import { orderFeatures } from "./config";
import { categoryOf } from "./categories";
import { FeatureScope } from "../host/scope";
import { createSettingsState } from "./state";
import { buildTemplate } from "./template";

export class ObPluginSettingTab extends PluginSettingTab {
  private readonly plugin: ObPluginPlugin;
  private readonly features: FeatureModule[];
  /**
   * 面板级作用域：`display()` 每次重绘都换一份，`hide()` 时释放。
   * 窗口 / 容器上的监听全挂这里，避免面板反复重绘时监听叠加。
   */
  private scope: FeatureScope;

  constructor(app: App, plugin: ObPluginPlugin, features: FeatureModule[]) {
    super(app, plugin);
    this.plugin = plugin;
    this.features = features;
    this.scope = new FeatureScope(app.workspace);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    // 重绘前先换一份干净的作用域：上一次 display 挂的监听不撤会叠加
    this.scope.dispose();
    this.scope = new FeatureScope(this.app.workspace);

    const root = containerEl.createDiv();
    const orderedFeatures = orderFeatures(this.features, this.plugin.settings.featureOrder);
    root.innerHTML = buildTemplate(
      orderedFeatures.map((feature) => ({
        id: feature.id,
        name: feature.name,
        category: categoryOf(feature.id),
        html: feature.settingsCard(),
      })),
    );

    const closeAll = (): void => {
      root
        .querySelectorAll<HTMLDetailsElement>(".obplugin-feature-menu-wrap[open]")
        .forEach((menu) => {
          menu.open = false;
        });
    };

    const closeMenus = (event: Event): void => {
      const target = event.target as Node | null;
      if (!target) return;
      root
        .querySelectorAll<HTMLDetailsElement>(".obplugin-feature-menu-wrap[open]")
        .forEach((menu) => {
          if (!menu.contains(target)) menu.open = false;
        });
    };

    const closeOnEscape = (event: Event): void => {
      if ((event as KeyboardEvent).key === "Escape") closeAll();
    };

    const closeOnBlur = (): void => closeAll();

    // 运行时行的动作浮层改用原生 popover，浏览器自带「点外部 / Esc 收起」，这里不再挂监听

    // 兜底：浮层自带透明背板，点击背板直接收起，不依赖事件传播顺序
    const onClick = (event: Event): void => {
      const target = event.target as HTMLElement | null;
      if (target?.classList.contains("obplugin-feature-backdrop")) closeAll();
    };
    this.scope.onDom(root, "click", onClick);

    // 用 window 捕获阶段：比 document 更早，Obsidian 自己的事件处理挡不住
    this.scope.onDom(window, "pointerdown", closeMenus, true);
    this.scope.onDom(window, "keydown", closeOnEscape, true);
    this.scope.onDom(window, "blur", closeOnBlur);

    // 每次 display 前重新注册，保证拿到最新的插件实例与设置
    Alpine.data("obpluginSettings", () =>
      createSettingsState({ plugin: this.plugin, features: this.features }),
    );
    Alpine.initTree(root);
    // 模板里所有 `[data-tip]` 统一接上共享的即时悬浮提示
    enhanceTooltips(root);
    // 齿轮提示不能是一句到处一样的「命令与图标」：换成该功能实际挂了几条、隐藏了几条
    this.refreshCapabilityTips(root);
  }

  /** 卡片齿轮的悬浮提示：按当前注册结果生成「命令 N · 图标 M（隐藏 K）」 */
  private refreshCapabilityTips(root: HTMLElement): void {
    const gears = root.querySelectorAll<HTMLElement>(".obplugin-card-gear");
    for (let index = 0; index < gears.length; index += 1) {
      const gear = gears[index];
      const featureId = gear.dataset.featureId;
      if (!featureId) continue;
      // 惰性求值：样式设置的「切换样式：xxx」要等 CSS 解析完才注册，
      // 面板渲染时先算一次会少算，甚至一直是 0
      attachTooltip(gear, () => {
        const summary = capabilitySummary(this.plugin.listCapabilities(featureId));
        return summary || "命令与功能区图标";
      });
    }
  }

  hide(): void {
    this.scope.dispose();
    Alpine.destroyTree(this.containerEl);
    hideTooltip(this.containerEl.ownerDocument);
  }

}
