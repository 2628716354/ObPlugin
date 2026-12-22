/**
 * 设置面板状态分片共用的类型。
 *
 * 每张卡片一个分片（`state/*.ts`），由 `state/index.ts` 拼成 Alpine 组件状态：
 * 分片只负责自己那块的字段与动作，跨分片的调用（如开关功能后刷新仓库切换状态）
 * 通过 `this` 直接调，Alpine 调用时 `this` 就是拼好的整份状态。
 */
import type { SettingsPluginHost } from "../plugin-host";
import type { FeatureModule } from "../../feature";

/** Alpine 提供的魔术属性（只声明用到的那几个） */
export interface AlpineScope {
  $watch?(path: string, callback: (value: boolean) => void): void;
  $refs?: Record<string, HTMLElement>;
  $root?: HTMLElement;
  $nextTick?(callback: () => void): void;
}

/** 分片工厂的入参：插件实例与功能清单 */
export interface SettingsContext {
  plugin: SettingsPluginHost;
  features: FeatureModule[];
  /** 收藏变化后的回调：设置面板用它把卡片挪进 / 挪出「收藏」页 */
  onFavoritesChange?(favorites: string[]): void;
}
