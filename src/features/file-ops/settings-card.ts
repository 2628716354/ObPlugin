import { featureCardHeader } from "../../core/settings/feature-card";

/** 「文件操作」功能在设置面板中的卡片 */
export function fileOpsSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "file-ops",
    title: "文件操作",
    desc: "把系统文件粘进 Vault、把 Vault 文件拖出到其它程序（仅桌面端）",
    help: [
      "在文件列表里选中文件后 Ctrl+C / Ctrl+X，会把文件路径写进系统剪贴板，可直接粘到资源管理器或聊天窗口",
      "选中文件夹后 Ctrl+V，会把系统剪贴板里复制的文件搬进该文件夹；同名文件自动加 (1)、(2)，不覆盖",
      "Vault 内的文件之间复制 / 剪切走 Obsidian 自己的接口，移动时双链会自动更新",
      "拖拽文件出窗口会发起系统级拖拽；代价是 Obsidian 原有的「拖笔记到编辑器插入链接」会被取代 —— 停用本功能即可恢复",
      "移动端没有系统剪贴板文件与原生拖拽能力，本功能只在桌面端生效",
    ],
  })}
  </div>`;
}
