/**
 * 「压缩包导入」设置卡片：说明落盘规则、显示当前 Obsidian 附件目录、提供导入入口。
 *
 * 附件目录直接读 Obsidian 原生设置，不在这里重复配置。
 */
import { featureCardHeader } from "../../core/settings/feature-card";
import { settingRow } from "../../core/settings/setting-row";

export function zipImportSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "zip-import",
    title: "压缩包导入",
    desc: "把 zip 里的 Markdown 放到 Vault 根目录，图片等附件放到 Obsidian 指定的附件目录，并自动改写图片链接",
    help: [
      "入口：命令面板「导入压缩包：Markdown 到根目录，附件到附件目录」，或在文件列表里右键 .zip 文件选「压缩包导入：Markdown 与附件」",
      "包内所有 .md 扁平化放到 Vault 根目录（不保留包内子目录）；其余文件（图片 / PDF 等）统一放到 Obsidian「设置 → 文件与链接 → 附件默认存放路径 → 附件文件夹路径」指定的目录",
      "Markdown 里的标准图片链接 ![alt](path) 与双链嵌入 ![[path|alt]] 会按包内原路径映射到新附件路径；代码围栏与行内代码里的文字不改动",
      "目标路径已有同名文件时自动加 (1)、(2) 避让，绝不覆盖已有笔记或附件",
      "拒绝 .. 等不安全的压缩包路径（Zip Slip），自动跳过 __MACOSX / .DS_Store 等系统文件",
      "附件目录在打开设置面板时读取；在 Obsidian 原生设置里改完路径后，点下面的「刷新」即可同步",
    ],
  })}

    <div class="obplugin-divider"></div>
    <div class="obplugin-settings-rows">
      ${settingRow({
        title: "当前附件目录",
        inline: true,
        tip: "取自 Obsidian 原生设置「附件默认存放路径 → 附件文件夹路径」，改完后点「刷新」重新读取",
        control: `<span class="obplugin-row-value" x-text="zipImportAttachmentFolder"></span><button class="obplugin-btn" type="button" x-on:click="refreshZipImportAttachmentFolder">刷新</button>`,
      })}
      ${settingRow({
        title: "选择压缩包",
        inline: true,
        tip: [".zip 可以在 Vault 外，也可以在 Vault 内右键导入", "导入结果会提示 Markdown 篇数、附件个数与未匹配图片数"],
        control: `<button class="obplugin-btn" type="button" x-on:click="openZipImportPicker">选择 .zip 导入…</button>`,
      })}
    </div>
  </div>`;
}
