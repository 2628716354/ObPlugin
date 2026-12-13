/**
 * 「清理附件」设置卡片：删除去向、排除目录、删除后是否弹清单。
 *
 * 卡片本身不发命令，只用来说明怎么用；实际清理走命令面板的两条命令（或功能区图标）。
 */
import { featureCardHeader } from "../../core/settings/feature-card";
import { settingRow } from "../../core/settings/setting-row";
import { IMAGE_EXTENSION_TEXT } from "./core";

/** 开关行：标签 + 说明 + 悬浮提示，改动即时保存 */
function switchRow(title: string, tip: string | string[], model: string): string {
  return settingRow({
    title,
    tip,
    inline: true,
    control: `<label class="obplugin-switch">
        <input type="checkbox" x-model="${model}" x-on:change="persistCleanImages" />
        <span class="obplugin-slider"></span>
      </label>`,
  });
}

export function cleanImagesSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "clean-images",
    title: "清理附件",
    desc: "找出没有被任何笔记引用的图片 / 附件，一键删除",
    help: [
      "命令面板里有两条：「清理未引用的图片」只处理图片；「清理未引用的附件」处理除 Markdown 笔记以外的全部文件（含图片、PDF、压缩包等）",
      `图片扩展名按 ${IMAGE_EXTENSION_TEXT} 识别`,
      "判定依据是 Obsidian 已解析出的链接关系：双链、嵌入、Markdown 链接，以及被 canvas / 其它笔记引用的文件都算「在用」，不会被删",
      "没有引用时会直接提示「都在使用中」，不会弹确认框；有引用清单一律先算好再删，不会边扫边删",
      "删除去向按下面的设置走：Obsidian 回收站最稳妥（文件进 Vault 根目录的 .trash，可随时找回）；系统回收站交给操作系统；永久删除不可恢复，执行前会再确认一次并列出文件",
      "仅本 Vault 内生效，不会触碰 Vault 之外的任何文件",
    ],
  })}

    <div class="obplugin-divider"></div>
    <div class="obplugin-settings-rows">
      ${settingRow({
        title: "删除去向",
        inline: true,
        tip: [
          "Obsidian 回收站：移到 Vault 根目录的 .trash 文件夹，可在文件列表里找回",
          "系统回收站：移到操作系统的回收站",
          "永久删除：直接删文件，不可恢复；执行前会弹窗确认并列出文件",
        ],
        control: `<select class="dropdown" x-model="cleanImagesDeleteOption" x-on:change="persistCleanImages">
        <option value="obsidian-trash">Obsidian 回收站</option>
        <option value="system-trash">系统回收站</option>
        <option value="permanent">永久删除</option>
      </select>`,
      })}
      ${settingRow({
        title: "排除目录",
        tip: [
          "填 Vault 内的相对路径，例如「模板/素材」或「attachments」；多个目录用逗号或换行分隔",
          "这些目录里的文件一律不参与清理，适合放「暂时没引用但还要留着」的素材",
          "路径从 Vault 根目录算起，不用写 Vault 名称；填错路径不会报错，但也不会生效，建议从文件列表复制",
        ],
        control: `<textarea
        class="obplugin-textarea"
        rows="3"
        placeholder="例如：素材/待用&#10;attachments"
        x-model="cleanImagesExcludedFolders"
        x-on:change="persistCleanImages"
      ></textarea>`,
        note: "不区分大小写；留空表示不排除任何目录。",
      })}
      ${switchRow(
        "含子目录",
        "勾上后，排除目录下的所有子目录也一起跳过；不勾只排除该目录里的直接文件",
        "cleanImagesExcludeSubfolders",
      )}
      ${switchRow(
        "删除后显示清单",
        "删除完成后弹窗列出这次删掉的文件与体积，方便核对；文件很多时弹窗可滚动",
        "cleanImagesLogsModal",
      )}
    </div>
  </div>`;
}
