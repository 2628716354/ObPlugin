import { featureCardHeader } from "../../core/settings/feature-card";
import { settingRow } from "../../core/settings/setting-row";

/** 「导出」功能在设置面板中的卡片（PDF 排版参数收在导出弹窗里，这里只留全局落盘选项） */
export function exportSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "export",
    title: "导出设置",
    desc: "命令「导出当前笔记…」里可选 PDF / DOCX / EPUB 与导出范围",
  })}
<div class="obplugin-settings-rows">
${settingRow({
  title: "默认导出目录",
  tip: [
    "支持 Vault 内相对路径，如 导出/DOCX",
    "支持桌面端绝对路径，如 D:\\导出 或 /Users/me/导出",
    "支持模板变量：导出/{{year}}/{{month}}、{{fileName}} 等（见下方说明）",
    "留空则每次弹出另存为对话框；目录不存在会自动创建",
  ],
  control: `<input
        class="obplugin-input"
        type="text"
        placeholder="留空 = 每次询问，例如：导出/{{year}} 或 D:\\导出"
        x-model="exportFolder"
        x-on:change="persistFolder"
      />`,
})}
${settingRow({
  title: "文件名模板",
  tip: [
    "留空 = 直接用笔记名，如「我的笔记.pdf」",
    "可用变量：{{fileName}}、{{date}}、{{time}}、{{datetime}}、{{timestamp}}、{{year}}、{{month}}、{{day}}、{{hour}}、{{minute}}、{{second}}、{{vaultName}}",
    "例：{{fileName}}-{{date}} 会得到「我的笔记-2026-12-13.pdf」；目录里也可以用同一套变量",
  ],
  control: `<input
        class="obplugin-input"
        type="text"
        placeholder="留空 = 笔记名，例如：{{fileName}}-{{date}}"
        x-model="exportFileNameTemplate"
        x-on:change="persistFileNameTemplate"
      />`,
})}
${settingRow({
  title: "同名文件处理",
  inline: true,
  tip: ["覆盖：直接替换目录中的同名文件", "自动加序号：保留旧文件，新文件追加 (1)、(2)"],
  control: `<div class="obplugin-dropdown" x-bind:data-open="conflictOpen" x-on:click.outside="closeConflictMenu">
        <button class="obplugin-dropdown-btn" type="button" x-on:click="toggleConflictMenu">
          <span x-show="conflictMode === 'overwrite'">覆盖</span>
          <span x-show="conflictMode !== 'overwrite'">自动加序号</span>
          <span class="obplugin-caret"></span>
        </button>
        <div class="obplugin-dropdown-menu" x-show="conflictOpen">
          <button
            type="button"
            class="obplugin-dropdown-item"
            x-bind:data-active="conflictMode === 'overwrite'"
            x-on:click="chooseConflict('overwrite')"
          >覆盖同名文件</button>
          <button
            type="button"
            class="obplugin-dropdown-item"
            x-bind:data-active="conflictMode === 'rename'"
            x-on:click="chooseConflict('rename')"
          >自动加序号 (1)、(2)</button>
        </div>
      </div>`,
})}
</div>
  </div>`;
}
