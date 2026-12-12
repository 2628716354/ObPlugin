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
import { createSettingsState } from "./state";
import { buildTemplate } from "./template";

export class ObPluginSettingTab extends PluginSettingTab {
  private readonly plugin: ObPluginPlugin;
  private readonly features: FeatureModule[];
  /** 点击齿轮菜单外部 / 窗口失焦时收起浮层 */
  private outsideHandler: ((event: Event) => void) | null = null;
  /** Esc 收起浮层 */
  private escapeHandler: ((event: Event) => void) | null = null;
  /** 窗口失焦（切到其它应用）时收起浮层 */
  private blurHandler: (() => void) | null = null;
  private clickHandler: ((event: Event) => void) | null = null;
  /** 运行时动作浮层的 pointerdown / Esc / 失焦监听 */
  private runtimeMoreHandlers: {
    pointer: (event: Event) => void;
    escape: (event: Event) => void;
    blur: () => void;
  } | null = null;

  constructor(app: App, plugin: ObPluginPlugin, features: FeatureModule[]) {
    super(app, plugin);
    this.plugin = plugin;
    this.features = features;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    const root = containerEl.createDiv();
    const orderedFeatures = orderFeatures(this.features, this.plugin.settings.featureOrder);
    root.innerHTML = buildTemplate(
      orderedFeatures.map((feature) => ({
        id: feature.id,
        name: feature.name,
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

    // 运行时行的动作浮层也走同一套「点别处 / Esc / 失焦就收起」，
    // 但它用原生 <details>，不受 `.obplugin-feature-menu-wrap` 那套选择器管，
    // 这里单独挂一个指针监听（放在 tab 里而不是 Alpine 状态里，确保 display 时一定装上）
    const closeRuntimeMore = (event?: Event): void => {
      const target = (event?.target as Node | null) ?? null;
      document
        .querySelectorAll<HTMLDetailsElement>("details.obplugin-runtime-more[open]")
        .forEach((menu) => {
          if (!target || !menu.contains(target)) menu.open = false;
        });
    };
    const onRuntimePointerDown = (event: Event): void => closeRuntimeMore(event);
    const onRuntimeEscape = (event: Event): void => {
      if ((event as KeyboardEvent).key === "Escape") closeRuntimeMore();
    };
    const onRuntimeBlur = (): void => closeRuntimeMore();

    window.addEventListener("pointerdown", onRuntimePointerDown, true);
    window.addEventListener("keydown", onRuntimeEscape, true);
    window.addEventListener("blur", onRuntimeBlur);
    this.runtimeMoreHandlers = {
      pointer: onRuntimePointerDown,
      escape: onRuntimeEscape,
      blur: onRuntimeBlur,
    };

    // 兜底：浮层自带透明背板，点击背板直接收起，不依赖事件传播顺序
    const onClick = (event: Event): void => {
      const target = event.target as HTMLElement | null;
      if (target?.classList.contains("obplugin-feature-backdrop")) closeAll();
    };
    root.addEventListener("click", onClick);
    this.clickHandler = onClick;

    // 用 window 捕获阶段：比 document 更早，Obsidian 自己的事件处理挡不住
    window.addEventListener("pointerdown", closeMenus, true);
    window.addEventListener("keydown", closeOnEscape, true);
    window.addEventListener("blur", closeOnBlur);
    this.outsideHandler = closeMenus;
    this.escapeHandler = closeOnEscape;
    this.blurHandler = closeOnBlur;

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
    if (this.runtimeMoreHandlers) {
      window.removeEventListener("pointerdown", this.runtimeMoreHandlers.pointer, true);
      window.removeEventListener("keydown", this.runtimeMoreHandlers.escape, true);
      window.removeEventListener("blur", this.runtimeMoreHandlers.blur);
      this.runtimeMoreHandlers = null;
    }
    if (this.outsideHandler) {
      window.removeEventListener("pointerdown", this.outsideHandler, true);
      this.outsideHandler = null;
    }
    if (this.escapeHandler) {
      window.removeEventListener("keydown", this.escapeHandler, true);
      this.escapeHandler = null;
    }
    if (this.blurHandler) {
      window.removeEventListener("blur", this.blurHandler);
      this.blurHandler = null;
    }
    if (this.clickHandler) {
      this.containerEl.removeEventListener("click", this.clickHandler);
      this.clickHandler = null;
    }
    Alpine.destroyTree(this.containerEl);
    hideTooltip(this.containerEl.ownerDocument);
  }

}
