import { capabilityGear } from "../../core/settings/capability-modal";

/** 「样式设置」功能在设置面板中的卡片 */
export function styleSettingsCard(): string {
  return `
  <div class="obplugin-card">
    <div class="obplugin-card-header">
      <div class="obplugin-card-head">
        <span class="obplugin-card-title">样式设置</span>${capabilityGear("style-settings")}
      </div>
      <div class="obplugin-card-desc">识别主题与 CSS 片段里的 @settings 注释块：颜色、字体、尺寸、开关与 body 类名都能在面板里直接调，改完立即生效。</div>
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">外观参数</span>
        <span class="obplugin-help" data-tip="值保存在 ObPlugin 的 data.json（settings.styleSettings），不改动主题与片段文件&#10;面板内支持搜索、分组折叠、单项还原、导入 / 导出 JSON&#10;也可用命令「在侧边栏打开样式设置」常驻侧边栏">?</span>
      </div>
      <button class="obplugin-btn obplugin-btn--small obplugin-btn--secondary" type="button" x-on:click="openStyleSettings">
        管理样式设置
      </button>
    </div>
  </div>`;
}
