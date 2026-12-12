/**
 * 打开本插件的设置面板并定位到本插件的页签。
 *
 * 用的是未公开接口，宿主改结构时只能降级成「只打开设置」；调用处不该再各自写一遍 try/catch。
 */
import type { FeatureHost } from "../feature";

export function openPluginSettings(plugin: Pick<FeatureHost, "app" | "manifest">): void {
  const setting = (plugin.app as unknown as {
    setting?: { open?(): void; openTabById?(id: string): void };
  }).setting;
  try {
    setting?.open?.();
    setting?.openTabById?.(plugin.manifest.id);
  } catch (error) {
    console.warn("[obplugin] 打开设置面板失败", error);
  }
}
