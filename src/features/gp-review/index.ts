/**
 * 「GP复盘」功能模块：命令面板打开二级界面，设置面板选择数据源与目标文件。
 */
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { openGpReview } from "./modal";
import { gpReviewSettingsCard } from "./settings-card";

const OPEN_COMMAND = "gp-review-open";

export const gpReviewFeature: FeatureModule = {
  id: "gp-review",
  name: "GP复盘",
  register(host: FeatureHost): FeatureRegistration {
    host.addCommand({
      id: OPEN_COMMAND,
      name: "GP复盘：打开复盘界面",
      callback: () => {
        void openGpReview(host.app, host.settings.gpReview);
      },
    });
    return {
      dispose() {
        host.removeCommand(OPEN_COMMAND);
      },
    };
  },
  settingsCard: gpReviewSettingsCard,
};
