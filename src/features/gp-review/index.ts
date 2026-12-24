/**
 * 「GP复盘」功能模块：侧边栏图标或命令面板打开二级界面，设置面板选择数据源与目标文件。
 */
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { openGpReview } from "./modal";
import { gpReviewSettingsCard } from "./settings-card";

const OPEN_COMMAND = "gp-review-open";

export const gpReviewFeature: FeatureModule = {
  id: "gp-review",
  name: "GP复盘",
  register(host: FeatureHost): FeatureRegistration {
    const open = (): void => {
      void openGpReview(host.app, host.settings.gpReview);
    };
    // 走 FeatureHost → CapabilityRegistry，卡片齿轮里可以隐藏 / 改名 / 换图标
    host.addRibbonIcon("trending-up", "GP复盘", open);
    host.addCommand({
      id: OPEN_COMMAND,
      name: "GP复盘：打开复盘界面",
      callback: open,
    });
    return {
      dispose() {
        host.removeCommand(OPEN_COMMAND);
      },
    };
  },
  settingsCard: gpReviewSettingsCard,
};
