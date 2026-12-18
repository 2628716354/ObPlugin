/**
 * 设置面板：Alpine.js（CSP 构建）管理交互状态。
 * 状态方法只调插件实例的设置/更新接口，不在这里放网络与渲染逻辑。
 */
import { App, PluginSettingTab } from "obsidian";
import Alpine from "@alpinejs/csp";
import type ObPluginPlugin from "../../main";
import type { FeatureModule } from "../feature";
import { attachTooltip, enhanceTooltips, hideTooltip } from "../ui/tooltip";
import { enhanceNativeSelects } from "../ui/dropdown";
import { capabilitySummary } from "../capabilities";
import { orderFeatures } from "./config";
import { categoryOf } from "./categories";
import { placeFeatureCards } from "./card-placement";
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
    // 设置内容区固定预留滚动条槽位：各标签页内容高度不同，滚动条出现 / 消失
    // 会让卡片可用宽度跟着变，切换标签时就会左右抖动
    containerEl.addClass("obplugin-settings-scroll");
    // 重绘前先换一份干净的作用域：上一次 display 挂的监听不撤会叠加
    this.scope.dispose();
    this.scope = new FeatureScope(this.app.workspace);

    const root = containerEl.createDiv();
    const orderedFeatures = orderFeatures(this.features, this.plugin.settings.featureOrder);
    // 卡片的全局顺序：收藏页以外的卡片都按它还原到各自分类页
    const orderedIds = orderedFeatures.map((feature) => feature.id);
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
      createSettingsState({
        plugin: this.plugin,
        features: this.features,
        onFavoritesChange: (favorites) => placeFeatureCards(root, orderedIds, favorites),
      }),
    );
    Alpine.initTree(root);
    // 设置卡片模板里的原生 select 统一升级成自研 Dropdown（保留 Alpine 绑定）
    enhanceNativeSelects(root);
    // 收藏的卡片挪进「收藏」页，其余按全局顺序留在原分类页
    placeFeatureCards(root, orderedIds, this.plugin.settings.favoriteFeatures);
    // 模板里所有 `[data-tip]` 统一接上共享的即时悬浮提示
    enhanceTooltips(root);
    // 齿轮提示不能是一句到处一样的「命令与图标」：换成该功能实际挂了几条、隐藏了几条
    this.refreshCapabilityTips(root);
    // 星标提示随收藏状态变化，静态 data-tip 对已收藏的卡片会误导
    this.refreshFavoriteTips(root);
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

  /** 星标悬浮提示：未收藏提示收藏，已收藏提示取消 */
  private refreshFavoriteTips(root: HTMLElement): void {
    root.querySelectorAll<HTMLElement>(".obplugin-card-star").forEach((star) => {
      attachTooltip(star, () =>
        star.dataset.active === "true" ? "已收藏，点击取消收藏" : "收藏到「收藏」页",
      );
    });
  }

  hide(): void {
    this.scope.dispose();
    Alpine.destroyTree(this.containerEl);
    hideTooltip(this.containerEl.ownerDocument);
    // 布局类只在本次打开期间需要，摘掉以免影响其它插件的设置页
    this.containerEl.removeClass("obplugin-settings-scroll");
  }

}
