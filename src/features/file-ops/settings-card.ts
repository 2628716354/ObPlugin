import { featureCardHeader } from "../../core/settings/feature-card";

/** 「文件操作」功能在设置面板中的卡片 */
export function fileOpsSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "file-ops",
    title: "文件操作",
    desc: "系统文件粘进 Vault、Vault 文件拖到任何地方（仅桌面端）",
    help: [
      "文件列表里选中文件后 Ctrl+C / Ctrl+X：同时写入 Obsidian 内部剪贴板与系统剪贴板，可直接粘到资源管理器 / 聊天窗口",
      "点过文件夹后 Ctrl+V：把剪贴板里的文件搬进该文件夹；同名自动加 (1)、(2)，不覆盖",
      "Vault 内的文件之间复制 / 剪切走 Obsidian 自己的接口，移动时双链会自动更新",
      "拖拽：直接拖保持 Obsidian 原生行为（拖进文件夹移动、拖到编辑器插入链接）；按住 Ctrl / Cmd 拖才转成系统级拖拽，把文件拖到资源管理器 / 聊天窗口等其它程序",
      "移动端没有系统剪贴板文件与原生拖拽能力，本功能只在桌面端生效",
    ],
  })}
  </div>`;
}
