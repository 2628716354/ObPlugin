/**
 * 设置面板：Alpine.js（CSP 构建）管理交互状态。
 * 状态方法只调插件实例的设置/更新接口，不在这里放网络与渲染逻辑。
 */
import { App, PluginSettingTab } from "obsidian";
import Alpine from "@alpinejs/csp";
import type { SettingsPlugin } from "./plugin-host";
import type { FeatureModule } from "../feature";
import { attachTooltip, enhanceTooltips, hideTooltip } from "../ui/tooltip";
import { Dropdown } from "../ui/dropdown";
import { capabilitySummary } from "../capabilities";
import { orderFeatures } from "./config";
import { categoryOf } from "./categories";
import { placeFeatureCards } from "./card-placement";
import { FeatureScope } from "../host/scope";
import { createSettingsState } from "./state";
import { buildTemplate } from "./template";

/**
 * 把设置卡片模板里的原生 `select.dropdown` 升级成自研 Dropdown。
 * 直接读写元素所在 Alpine 作用域的数据（`x-model` 字段 + `x-on:change` 方法），
 * 升级后把原生 select 从 DOM 移除，不保留隐藏的原生控件。
 */
function enhanceAlpineSelects(root: HTMLElement): () => void {
  const cleanups: Array<() => void> = [];
  const selects = root.querySelectorAll<HTMLSelectElement>("select.dropdown");
  for (const select of Array.from(selects)) {
    const model = select.getAttribute("x-model");
    const change = select.getAttribute("x-on:change");
    const parent = select.parentElement;
    if (!model || !parent) continue;
    const scope = Alpine.$data(select);
    if (!scope) continue;

    const dropdown = new Dropdown(parent);
    parent.insertBefore(dropdown.containerEl, select);
    for (const option of Array.from(select.options)) {
      const label = option.textContent ?? option.value;
      if (option.disabled && !option.value) dropdown.addDivider(label);
      else dropdown.addOption(option.value, label);
    }
    const readModel = (): string => {
      const current = scope[model];
      return current == null ? "" : String(current);
    };
    dropdown.setValue(readModel() || select.value);
    if (select.disabled) dropdown.setDisabled(true);

    // 状态被其它操作改动时，展开前先把值同步回自定义下拉
    const sync = (): void => {
      const next = readModel();
      if (dropdown.getValue() !== next) dropdown.setValue(next);
    };
    dropdown.buttonEl.addEventListener("pointerdown", sync, true);
    dropdown.buttonEl.addEventListener("keydown", sync, true);

    dropdown.onChange((value) => {
      scope[model] = value;
      const handler = change ? scope[change] : null;
      if (typeof handler === "function") {
        // 现有 change 处理器只读 event.target.value（见 onPresetChange），
        // 这里给一个最小的 change 事件形状，保持原有签名与行为
        const event = { target: { value } } as unknown as Event;
        (handler as (this: unknown, event?: Event) => unknown).call(scope, event);
      }
    });

    Alpine.destroyTree(select);
    select.remove();
    cleanups.push(() => dropdown.destroy());
  }
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}

export class ObPluginSettingTab extends PluginSettingTab {
  private readonly plugin: SettingsPlugin;
  private readonly features: FeatureModule[];
  /**
   * 面板级作用域：`display()` 每次重绘都换一份，`hide()` 时释放。
   * 窗口 / 容器上的监听全挂这里，避免面板反复重绘时监听叠加。
   */
  private scope: FeatureScope;

  constructor(app: App, plugin: SettingsPlugin, features: FeatureModule[]) {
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
    // 设置卡片模板里的原生 select 统一升级成自研 Dropdown，直接绑定 Alpine 状态
    this.scope.cleanup(enhanceAlpineSelects(root));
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
