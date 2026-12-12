/**
 * 「AnyToMd」设置卡片：转换器运行时的状态、勾选、下载 / 重装 / 移除，以及 AI 打分。
 *
 * 运行时那一块走 `core/settings/runtime-block.ts` 的通用组件，与 ACP 运行时同构：
 * 每个转换器一行（左侧勾选决定右键用哪些、顺序即尝试顺序），行尾固定「打开目录 /
 * 检查更新 / 下载」，测试、PDF 模型、移除收进展开面板；进度条两行共用
 * （`anydocProgress*`，避免与 ACP 的 `runtimeProgress*` 撞名）。
 *
 * AI 打分不是运行时，单独一段放在下面：开关 + 达标分数线两行。
 */
import { featureCardHeader } from "../../core/settings/feature-card";
import {
  RUNTIME_ICONS,
  runtimeIconButton,
  runtimeMoreButton,
  runtimeRow,
  runtimeSection,
} from "../../core/settings/runtime-block";
import { settingRow } from "../../core/settings/setting-row";
import { converterList, type Converter } from "./converters";

/** 一行运行时：左勾选 + 状态胶囊 + 行尾主图标 + 展开面板，动作都按转换器 id 传参 */
function converterRow(converter: Converter): string {
  // 状态字段按转换器分：anydoc / docling（见 state/any-to-md.ts）
  const field = converter.id;
  // PDF 模型只有 docling 需要，且必须用户手动下载（几百 MB，数字版 PDF 用不上）
  const modelsButton =
    converter.id === "docling"
      ? runtimeMoreButton({
          icon: RUNTIME_ICONS.models,
          label: "下载 PDF 模型",
          show: `${field}.installed && ${field}.modelsReady === false`,
          disabled: `${field}.busy`,
          onClick: "installDoclingModels()",
        })
      : "";
  return runtimeRow({
    id: `any-to-md-${converter.id}`,
    title: `${converter.name} 转换器`,
    help: converter.desc,
    checkbox: {
      value: converter.id,
      model: "converterIds",
      onChange: "persistAnyToMd",
    },
    statusText: `${field}.statusText`,
    statusState: `${field}.installed ? 'installed' : 'not-installed'`,
    // 行尾固定两个位置：打开所在位置 + 检查更新 / 下载（已安装与未安装二选一）
    primary: [
      runtimeIconButton({
        icon: RUNTIME_ICONS.folder,
        tip: "打开所在位置",
        show: `${field}.installed`,
        onClick: `openConverterFolder('${converter.id}')`,
      }),
      runtimeIconButton({
        icon: RUNTIME_ICONS.update,
        tip: "检查更新并下载（查 GitHub 最新版本，有新版会自动升级）",
        show: `${field}.installed`,
        disabled: `${field}.busy`,
        onClick: `checkConverterUpdate('${converter.id}')`,
      }),
      runtimeIconButton({
        icon: RUNTIME_ICONS.download,
        tip:
          converter.id === "docling"
            ? "下载并安装转换器（约 25MB，装好后离线可用）"
            : "下载并安装转换器（约 8MB，装好后离线可用）",
        show: `${field}.installed === false`,
        disabled: `${field}.busy || ${field}.supported === false`,
        onClick: `installConverter('${converter.id}')`,
      }),
    ].join("\n        "),
    more: [
      runtimeMoreButton({
        icon: RUNTIME_ICONS.test,
        label: "测试",
        show: `${field}.installed`,
        disabled: `${field}.busy`,
        onClick: `testConverterRuntime('${converter.id}')`,
      }),
      modelsButton,
      runtimeMoreButton({
        icon: RUNTIME_ICONS.trash,
        label: "删除",
        danger: true,
        show: `${field}.installed`,
        disabled: `${field}.busy`,
        onClick: `uninstallConverter('${converter.id}')`,
      }),
    ].filter((button) => button.length > 0).join("\n            "),
  });
}

/** AI 打分那一段：开关 + 达标分数线（复用 Wiki 模块的服务商配置，不单独存密钥） */
function aiSection(): string {
  return `${settingRow({
    title: "AI 打分",
    inline: true,
    tip: [
      "每个转换结果先用本地规则查结构：代码没围栏 / 页码页脚残留 / 段落被硬换行拆碎 / 标题没 # 分级，命中就直接换下一个转换器",
      "结构干净时才让 AI 复核语义并打 1~10 分，达到分数线就采用（这步能省掉大部分 token）",
      "所有转换器都不干净时，把问题最少的那份交给 AI 分段修复（合并段落、补标题层级、加代码围栏、还原表格、删页脚页码），修完再本地校验，没过带问题重试一次",
      "修复前先把原始转换结果落盘；修复成功后原地覆盖同一份文件 —— 失败也不会丢结果，也不用去 (1)(2) 里挑",
      "转换过程中同一条提示会显示阶段、段号、模型与已用时；每次模型请求都记到 %TEMP%\\obplugin-anytomd.log（只记大小与错误，不记正文）",
      "用的就是「Wiki 维护」里的服务商与密钥，没配 Key 时结构不合格的稿子会原样落盘并在提示里说明",
      "关掉则不调用模型：直接用第一个转换成功的转换器结果，不消耗 token",
    ],
    control: `<label class="obplugin-switch" data-tip="AI 打分">
        <input type="checkbox" x-model="anyToMdAiEnabled" x-on:change="persistAnyToMd" />
        <span class="obplugin-slider"></span>
      </label>`,
  })}
${settingRow({
  title: "达标分数线",
  inline: true,
  tip: [
    "范围 1~10，默认 7：结构干净时 AI 分数 ≥ 该值才直接采用",
    "调高更挑剔（更容易走到 AI 修复），调低更省钱",
  ],
  control: `<input
        class="obplugin-input"
        style="width: 96px"
        type="number"
        min="1"
        max="10"
        x-model="anyToMdAiThreshold"
        x-on:change="persistAnyToMd"
      />`,
})}`;
}

export function anyToMdSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "any-to-md",
    title: "AnyToMd",
    desc: "右键把 Word / PPT / Excel / PDF 等文件转成 Markdown（仅桌面端）",
    help: [
      "两个转换器可多选，勾选顺序即尝试顺序（anydoc 在上）；一个都没勾时按 anydoc 处理",
      "未安装的转换器会被跳过：anydoc 约 8MB，docling.rs 约 25MB，装好后离线可用",
      "anydoc：firecrawl/anydoc 的单文件原生模块，进程内转换、速度快；支持 Word（doc/docx/docm）、PPT（ppt/pps/pot/pptx/pptm/ppsx/ppsm）、Excel（xls/xlsx/xlsm/xlsb）、ODF（odt/ods/odp）、RTF、EPUB、CSV、PDF",
      "docling.rs：docling-project/docling.rs 的命令行程序，起子进程转换；支持 docx/pptx/xlsx/pdf/html/htm/csv（旧二进制格式、ODF、RTF、EPUB 不支持）",
      "docling.rs 转 PDF：数字版不装模型也能读文字层，但表格与代码的先后顺序会被打散；点「下载 PDF 模型」（models-v1 的 ONNX 模型，约 200~300MB）后会做版面分析，顺序与结构明显更好，扫描件也必须装",
      "用法：在文件列表里右键文件 →「AnyToMd：转换为 Markdown」；输出 Markdown 放在源文件同一目录，不覆盖已有文件（同名自动加 (1)、(2)）",
      "勾选的转换器里只要有一个支持该格式，右键就会出现菜单；右上角开关关掉后菜单不再出现，已下载的运行时仍保留",
      "转换完先做**本地确定性整理**：删页码/打印时间/「复制代码」残渣、把「一、」升成 ##、合并被硬换行拆碎的段落、给连续代码加 ``` 围栏 —— 这一步不花 token，模型不动也有结构能看的稿子",
      "开启 AI 后：本地整理 → 结构还脏就换下一个转换器（不打分，省 token）→ 全部试完仍不干净才让 AI 在整理结果上分段修复（每段约 6000 字、3 段并行；超过 12 万字不再交给 AI）",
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

    <div class="obplugin-divider"></div>
    <div class="obplugin-section-head">
      <div class="obplugin-section-head-text">
        <div class="obplugin-section-title">AI 打分与兜底</div>
        <div class="obplugin-card-desc">复用「Wiki 维护」里的服务商与 API Key；关掉打分则转换完直接落盘。</div>
      </div>
    </div>
${aiSection()}
  </div>`;
}
