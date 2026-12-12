/**
 * 「AnyToMd」设置卡片：转换器运行时的状态、下载 / 重装 / 移除。
 *
 * 交互照 Wiki 卡片的「运行时管理」块：一行状态 + 右侧动作按钮，下面一条可隐藏的进度条。
 */
import { featureCardHeader } from "../../core/settings/feature-card";

/** 移除按钮的图标（与运行时管理块保持同一个形状） */
const TRASH_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>
          </svg>`;

/** 下载 / 重新下载按钮共用同一组线条图标，和运行时管理块的行内按钮一致 */
const DOWNLOAD_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 3v12M12 15l4-4M12 15l-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>
          </svg>`;

const REINSTALL_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-3.2-6.9M21 4v5h-5"/>
          </svg>`;

export function anyToMdSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "any-to-md",
    title: "AnyToMd",
    desc: "右键把 Word / PPT / Excel / PDF 等文件转成 Markdown（仅桌面端）",
    help: [
      "转换器来自 firecrawl/anydoc（MIT 许可），首次使用需下载约 8MB 的单文件运行时，装好后离线可用",
      "支持格式：Word（doc/docx/docm）、PPT（ppt/pps/pot/pptx/pptm/ppsx/ppsm）、Excel（xls/xlsx/xlsm/xlsb）、ODF（odt/ods/odp）、RTF、EPUB、CSV、PDF",
      "用法：在文件列表里右键文件 →「AnyToMd：转换为 Markdown」；输出 Markdown 放在源文件同一目录，不覆盖已有文件（同名自动加 (1)、(2)）",
      "扫描版 PDF 不支持（本地没有 OCR），需要先自行 OCR 再转换",
    ],
  })}

    <div class="obplugin-divider"></div>
    <div class="obplugin-section-head">
      <div class="obplugin-section-head-text">
        <div class="obplugin-section-title">转化器运行时</div>
        <div class="obplugin-card-desc">下载到插件目录的 bin/anydoc/ 下，不改系统环境、不需要单独装 Node。</div>
      </div>
    </div>

    <div class="obplugin-runtime-row">
      <div class="obplugin-runtime-main">
        <span class="obplugin-runtime-text">
          <span class="obplugin-row-title">anydoc 原生模块</span>
          <span class="obplugin-runtime-desc">单文件 .node，按当前平台自动选择</span>
        </span>
      </div>
      <span
        class="obplugin-acp-status"
        x-bind:data-state="anydocInstalled ? 'installed' : 'not-installed'"
        x-text="anydocStatusText"
      ></span>
      <span class="obplugin-runtime-actions">
        <button
          class="obplugin-icon-btn"
          type="button"
          data-tip="下载转换器（约 8MB，装好后离线可用）"
          x-show="anydocInstalled === false"
          x-bind:disabled="anydocBusy || anydocSupported === false"
          x-on:click="installAnyDoc"
        >
          ${DOWNLOAD_ICON}
          <span class="obplugin-sr-only">下载转换器</span>
        </button>
        <button
          class="obplugin-icon-btn"
          type="button"
          data-tip="重新下载并覆盖当前运行时"
          x-show="anydocInstalled"
          x-bind:disabled="anydocBusy"
          x-on:click="installAnyDoc"
        >
          ${REINSTALL_ICON}
          <span class="obplugin-sr-only">重新安装转换器</span>
        </button>
        <button
          class="obplugin-icon-btn"
          type="button"
          data-tip="移除运行时（删除 bin/anydoc/）"
          x-show="anydocInstalled"
          x-bind:disabled="anydocBusy"
          x-on:click="uninstallAnyDoc"
        >
          ${TRASH_ICON}
          <span class="obplugin-sr-only">移除运行时</span>
        </button>
      </span>
    </div>

    <div class="obplugin-runtime-progress" x-show="anydocProgressVisible">
      <div class="obplugin-progress-track">
        <div class="obplugin-progress-fill" x-bind:style="anydocProgressStyle"></div>
      </div>
      <div class="obplugin-progress-row">
        <span class="obplugin-progress-text" x-text="anydocProgressText"></span>
      </div>
    </div>

    <div class="obplugin-card-desc" x-show="anydocSupported === false">
      当前平台没有对应的转换器运行时（仅桌面端 Windows x64 / macOS / Linux 可用）。
    </div>
  </div>`;
}
