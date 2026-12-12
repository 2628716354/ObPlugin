/**
 * 「AnyToMd」设置卡片：转换器运行时的状态、下载 / 重装 / 移除。
 *
 * 运行时那一块走 `core/settings/runtime-block.ts` 的通用组件，与 ACP 运行时同构，
 * 这里只提供本功能自己的绑定字段与按钮。
 */
import { featureCardHeader } from "../../core/settings/feature-card";
import {
  RUNTIME_ICONS,
  runtimeIconButton,
  runtimeRow,
  runtimeSection,
} from "../../core/settings/runtime-block";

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
      "右上角开关关掉后右键菜单不再出现，已下载的运行时仍保留，随时可再打开",
      "扫描版 PDF 不支持（本地没有 OCR），需要先自行 OCR 再转换",
    ],
  })}

    <div class="obplugin-divider"></div>
${runtimeSection({
  title: "运行时管理",
  desc: "下载到插件目录的 bin/anydoc/ 下，不改系统环境、不需要单独装 Node。仅桌面端可用。",
  aside: `<label class="obplugin-switch" data-tip="启用右键转换">
        <input type="checkbox" x-model="anyToMdEnabled" x-on:change="persistAnyToMd" />
        <span class="obplugin-slider"></span>
      </label>`,
  show: "anyToMdEnabled",
  rows: [
    runtimeRow({
      title: "anydoc 原生模块",
      desc: "单文件 .node，按当前平台自动选择",
      radio: {
        name: "obplugin-anydoc-runtime",
        value: "anydoc",
        model: "anydocRuntimeId",
        onChange: "refreshAnyDoc",
      },
      statusText: "anydocStatusText",
      statusState: "anydocInstalled ? 'installed' : 'not-installed'",
      actions: [
        runtimeIconButton({
          icon: RUNTIME_ICONS.folder,
          tip: "打开安装目录",
          show: "anydocInstalled",
          onClick: "openAnyDocFolder",
        }),
        runtimeIconButton({
          icon: RUNTIME_ICONS.update,
          tip: "检查更新（查 GitHub 最新版本，有新版会自动升级）",
          show: "anydocInstalled",
          disabled: "anydocBusy",
          onClick: "checkAnyDocUpdate",
        }),
        runtimeIconButton({
          icon: RUNTIME_ICONS.test,
          tip: "测试转换（用一小段 CSV 试转一次）",
          show: "anydocInstalled",
          disabled: "anydocBusy",
          onClick: "testAnyDocRuntime",
        }),
        runtimeIconButton({
          icon: RUNTIME_ICONS.reinstall,
          tip: "重新下载并覆盖当前运行时",
          show: "anydocInstalled",
          disabled: "anydocBusy",
          onClick: "installAnyDoc",
        }),
        runtimeIconButton({
          icon: RUNTIME_ICONS.trash,
          tip: "移除运行时（删除 bin/anydoc/）",
          show: "anydocInstalled",
          disabled: "anydocBusy",
          onClick: "uninstallAnyDoc",
        }),
        runtimeIconButton({
          icon: RUNTIME_ICONS.download,
          tip: "下载转换器（约 8MB，装好后离线可用）",
          show: "anydocInstalled === false",
          disabled: "anydocBusy || anydocSupported === false",
          onClick: "installAnyDoc",
        }),
      ].join("\n        "),
    }),
  ],
  progress: {
    visible: "anydocProgressVisible",
    style: "anydocProgressStyle",
    text: "anydocProgressText",
  },
  footer: `<div class="obplugin-card-desc" x-show="anydocSupported === false">
      当前平台没有对应的转换器运行时（仅桌面端 Windows x64 / macOS / Linux 可用）。
    </div>`,
})}
  </div>`;
}
