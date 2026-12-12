import { featureCardHeader } from "../../core/settings/feature-card";

/** 「文件操作」功能在设置面板中的卡片 */
export function fileOpsSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "file-ops",
    title: "文件操作",
    desc: "系统文件与 Vault 之间复制、拖出（仅桌面端）",
    help: [
      "拖拽保留 Obsidian 原生行为，插件不接管",
      "拖进来：从资源管理器直接拖入；拖出去：按住 Ctrl / Cmd 拖到资源管理器、聊天窗口",
      "复制粘贴：Ctrl+C / Ctrl+X 复制或剪切所选文件，点过文件夹后 Ctrl+V 粘进来（同名自动加 (1)、(2)）",
    ],
  })}
  </div>`;
}
