import { featureCardHeader } from "../../core/settings/feature-card";
import { settingRow } from "../../core/settings/setting-row";
import { PDF_PAGE_SIZES } from "./pdf/options";

/** 页面尺寸下拉项：选项固定，直接在这里生成，模板里只绑定状态字段 */
function pageSizeItems(): string {
  return PDF_PAGE_SIZES.map(
    (size) => `<button
            type="button"
            class="obplugin-dropdown-item"
            x-bind:data-active="pdfPageSize === '${size}'"
            x-on:click="choosePageSize('${size}')"
          >${size}</button>`,
  ).join("\n          ");
}

/** 「导出」功能在设置面板中的卡片 */
export function exportSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "export",
    title: "导出设置",
    desc: "当前包含「导出当前笔记为 DOCX / PDF / EPUB」",
  })}
${settingRow({
  title: "默认导出目录",
  tip: [
    "支持 Vault 内相对路径，如 导出/DOCX",
    "支持桌面端绝对路径，如 D:\\导出 或 /Users/me/导出",
    "留空则每次弹出另存为对话框；目录不存在会自动创建",
  ],
  control: `<input
        class="obplugin-input"
        type="text"
        placeholder="留空 = 每次询问，例如：导出/DOCX 或 D:\\导出"
        x-model="exportFolder"
        x-on:change="persistFolder"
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
    <div class="obplugin-divider"></div>
    <div class="obplugin-card-head">
      <span class="obplugin-section-title">PDF 排版</span>
      <span class="obplugin-help" data-tip="只影响「导出当前笔记为 PDF」&#10;单篇笔记可在 front matter 里用 pdf-page-size / pdf-margin / pdf-header / pdf-footer / pdf-print-background 覆盖&#10;改完可在命令面板执行「预览当前笔记的 PDF 排版」查看效果">?</span>
      <button
        class="obplugin-btn obplugin-btn--small"
        type="button"
        style="margin-left:auto"
        x-on:click="resetPdf"
      >恢复默认</button>
    </div>
${settingRow({
  title: "页面尺寸",
  inline: true,
  tip: ["纸张大小，与 PDF 阅读器的页面尺寸一致", "页边距按四边相同计算"],
  control: `<div class="obplugin-dropdown" x-bind:data-open="pdfPageSizeOpen" x-on:click.outside="closePageSizeMenu">
        <button class="obplugin-dropdown-btn" type="button" x-on:click="togglePageSizeMenu">
          <span x-text="pdfPageSize"></span>
          <span class="obplugin-caret"></span>
        </button>
        <div class="obplugin-dropdown-menu" x-show="pdfPageSizeOpen">
          ${pageSizeItems()}
        </div>
      </div>`,
})}
${settingRow({
  title: "页边距",
  inline: true,
  tip: ["单位毫米，四边相同（0~60）", "页眉 / 页脚画在页边距里，太窄会被正文挤掉"],
  control: `<input
        class="obplugin-input obplugin-input--short"
        type="number"
        min="0"
        max="60"
        step="1"
        x-model.number="pdfMargin"
        x-on:change="persistPdf"
      />`,
})}
${settingRow({
  title: "打印背景",
  inline: true,
  tip: ["开启后代码块、表格表头等背景色会一起打印", "关闭可省墨，但 PDF 里的底色会消失"],
  control: `<label class="obplugin-switch">
        <input type="checkbox" x-model="pdfPrintBackground" x-on:change="persistPdf" />
        <span class="obplugin-slider"></span>
      </label>`,
})}
${settingRow({
  title: "页眉",
  tip: [
    "留空 = 不打印页眉",
    "占位符：{title} 笔记标题、{page} 页码、{total} 总页数、{date} 导出日期",
    "例如：{title} · {date}",
  ],
  control: `<input
        class="obplugin-input"
        type="text"
        placeholder="留空 = 不打印页眉，例如：{title}"
        x-model="pdfHeader"
        x-on:change="persistPdf"
      />`,
})}
${settingRow({
  title: "页脚",
  tip: [
    "留空 = 不打印页脚",
    "占位符同上，例如：第 {page} 页 / 共 {total} 页",
  ],
  control: `<input
        class="obplugin-input"
        type="text"
        placeholder="留空 = 不打印页脚，例如：第 {page} 页 / 共 {total} 页"
        x-model="pdfFooter"
        x-on:change="persistPdf"
      />`,
})}
  </div>`;
}
