import { capabilityGear } from "../../core/settings/capability-modal";

/** 「导出」功能在设置面板中的卡片 */
export function exportSettingsCard(): string {
  return `
  <div class="obplugin-card">
    <div class="obplugin-card-header">
      <div class="obplugin-card-head">
        <span class="obplugin-card-title">导出设置</span>${capabilityGear("export")}
      </div>
      <div class="obplugin-card-desc">当前包含「导出当前笔记为 DOCX / PDF / EPUB」</div>
    </div>

    <div class="obplugin-field">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">默认导出目录</span>
        <span class="obplugin-help" data-tip="支持 Vault 内相对路径，如 导出/DOCX&#10;支持桌面端绝对路径，如 D:\\导出 或 /Users/me/导出&#10;留空则每次弹出另存为对话框；目录不存在会自动创建">?</span>
      </div>
      <input
        class="obplugin-input"
        type="text"
        placeholder="留空 = 每次询问，例如：导出/DOCX 或 D:\\导出"
        x-model="exportFolder"
        x-on:change="persistFolder"
      />
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">同名文件处理</span>
        <span class="obplugin-help" data-tip="覆盖：直接替换目录中的同名文件&#10;自动加序号：保留旧文件，新文件追加 (1)、(2)">?</span>
      </div>
      <div class="obplugin-dropdown" x-bind:data-open="conflictOpen" x-on:click.outside="closeConflictMenu">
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
      </div>
    </div>
  </div>`;
}
