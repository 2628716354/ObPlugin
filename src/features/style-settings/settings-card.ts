/** 「样式设置」功能在设置面板中的卡片 */
export function styleSettingsCard(): string {
  return `
  <div class="obplugin-card">
    <div class="obplugin-card-header">
      <div class="obplugin-card-head">
        <span class="obplugin-card-title">样式设置</span>
      </div>
      <div class="obplugin-card-desc">兼容主题与 CSS 片段中的 @settings 注释：在一个面板里调整颜色、字体、尺寸与 body 类名。</div>
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">外观参数</span>
        <span class="obplugin-help" data-tip="修改后立即生效；值保存在 ObPlugin 设置中，不改动原 CSS 片段&#10;支持导出 / 导入 JSON 与导出 CSS">?</span>
      </div>
      <button class="obplugin-btn obplugin-btn--small obplugin-btn--secondary" type="button" x-on:click="openStyleSettings">
        管理样式设置
      </button>
    </div>
  </div>`;
}
