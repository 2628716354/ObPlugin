/**
 * 「AnyToMd」设置卡片：转换器运行时的状态、单选、下载 / 重装 / 移除。
 *
 * 运行时那一块走 `core/settings/runtime-block.ts` 的通用组件，与 ACP 运行时同构：
 * 每个转换器一行（左侧单选决定右键用哪个），行内是打开目录 / 检查更新 / 测试 / 移除 /
 * 下载，进度条两行共用（`anydocProgress*`，避免与 ACP 的 `runtimeProgress*` 撞名）。
 */
import { featureCardHeader } from "../../core/settings/feature-card";
import {
  RUNTIME_ICONS,
  runtimeIconButton,
  runtimeRow,
  runtimeSection,
} from "../../core/settings/runtime-block";
import { converterList, type Converter } from "./converters";
import { DOCLING_MODELS_SIZE_HINT } from "./docling-models";

/** 一行运行时：左单选 + 状态胶囊 + 行内动作，动作都按转换器 id 传参 */
function converterRow(converter: Converter): string {
  // 状态字段按转换器分：anydoc / docling（见 state/any-to-md.ts）
  const field = converter.id;
  // PDF 模型只有 docling 需要，且必须用户手动下载（几百 MB，数字版 PDF 用不上）
  const modelsButton =
    converter.id === "docling"
      ? runtimeIconButton({
          icon: RUNTIME_ICONS.models,
          tip: `下载 PDF 模型（${DOCLING_MODELS_SIZE_HINT}，扫描件才需要；数字版 PDF 不需要）`,
          show: `${field}.installed && ${field}.modelsReady === false`,
          disabled: `${field}.busy`,
          onClick: "installDoclingModels()",
        })
      : "";
  return runtimeRow({
    title: `${converter.name} 转换器`,
    desc: converter.desc,
    radio: {
      name: "obplugin-any-to-md-converter",
      value: converter.id,
      model: "converterId",
      onChange: "persistAnyToMd",
    },
    statusText: `${field}.statusText`,
    statusState: `${field}.installed ? 'installed' : 'not-installed'`,
    actions: [
      runtimeIconButton({
        icon: RUNTIME_ICONS.folder,
        tip: "打开安装目录",
        show: `${field}.installed`,
        onClick: `openConverterFolder('${converter.id}')`,
      }),
      runtimeIconButton({
        icon: RUNTIME_ICONS.update,
        tip: "检查更新（查 GitHub 最新版本，有新版会自动升级）",
        show: `${field}.installed`,
        disabled: `${field}.busy`,
        onClick: `checkConverterUpdate('${converter.id}')`,
      }),
      runtimeIconButton({
        icon: RUNTIME_ICONS.test,
        tip:
          converter.id === "docling"
            ? "测试可执行（运行 docling-rs --version）"
            : "测试转换（用一小段 CSV 试转一次）",
        show: `${field}.installed`,
        disabled: `${field}.busy`,
        onClick: `testConverterRuntime('${converter.id}')`,
      }),
      modelsButton,
      runtimeIconButton({
        icon: RUNTIME_ICONS.trash,
        tip: `移除运行时（删除安装目录里的 ${converter.id} 目录）`,
        danger: true,
        show: `${field}.installed`,
        disabled: `${field}.busy`,
        onClick: `uninstallConverter('${converter.id}')`,
      }),
      runtimeIconButton({
        icon: RUNTIME_ICONS.download,
        tip:
          converter.id === "docling"
            ? "下载转换器（约 25MB，装好后离线可用）"
            : "下载转换器（约 8MB，装好后离线可用）",
        show: `${field}.installed === false`,
        disabled: `${field}.busy || ${field}.supported === false`,
        onClick: `installConverter('${converter.id}')`,
      }),
    ].filter((button) => button.length > 0).join("\n        "),
  });
}

export function anyToMdSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "any-to-md",
    title: "AnyToMd",
    desc: "右键把 Word / PPT / Excel / PDF 等文件转成 Markdown（仅桌面端）",
    help: [
      "两个转换器可选，左侧单选决定右键菜单用哪个；未安装时先在下面下载（anydoc 约 8MB，docling.rs 约 25MB），装好后离线可用",
      "anydoc：firecrawl/anydoc 的单文件原生模块，进程内转换、速度快；支持 Word（doc/docx/docm）、PPT（ppt/pps/pot/pptx/pptm/ppsx/ppsm）、Excel（xls/xlsx/xlsm/xlsb）、ODF（odt/ods/odp）、RTF、EPUB、CSV、PDF",
      "docling.rs：docling-project/docling.rs 的命令行程序，起子进程转换；支持 docx/pptx/xlsx/pdf/html/htm/csv（旧二进制格式、ODF、RTF、EPUB 不支持）",
      "docling.rs 转 PDF：数字版直接用（走 PDF 自带文字层）；扫描件要先点「下载 PDF 模型」（models-v1 的 ONNX 模型，约 200~300MB）后才会做版面分析",
      "用法：在文件列表里右键文件 →「AnyToMd：转换为 Markdown」；输出 Markdown 放在源文件同一目录，不覆盖已有文件（同名自动加 (1)、(2)）",
      "右键菜单只对当前选中转换器支持的格式出现；右上角开关关掉后菜单不再出现，已下载的运行时仍保留",
      "PDF 模型只在 docling 行、且尚未下载时出现下载按钮；重装 docling 会自动把已下好的模型搬到新目录，中途失败重试只补缺的文件",
    ],
  })}

    <div class="obplugin-divider"></div>
${runtimeSection({
  title: "运行时管理",
  desc: "下载到运行时根目录（Windows 为 D:\\.obplugin）下的 anydoc / docling 目录，不改系统环境、不需要单独装 Node。仅桌面端可用。",
  aside: `<label class="obplugin-switch" data-tip="启用右键转换">
        <input type="checkbox" x-model="anyToMdEnabled" x-on:change="persistAnyToMd" />
        <span class="obplugin-slider"></span>
      </label>`,
  show: "anyToMdEnabled",
  rows: converterList().map(converterRow),
  progress: {
    visible: "anydocProgressVisible",
    style: "anydocProgressStyle",
    text: "anydocProgressText",
  },
})}
  </div>`;
}
