/**
 * 「清理附件」卡片状态分片：删除去向、排除目录、含子目录与删除后清单开关。
 *
 * 清理命令每次都现读设置（扫描前才取），所以这里保存完立即生效，不需要重挂命令。
 */
import {
  normalizeDeleteOption,
  type DeleteOption,
} from "../../../features/clean-images/core";
import type { SettingsContext } from "./types";

export interface CleanImagesState {
  /** 删除去向：obsidian-trash / system-trash / permanent */
  cleanImagesDeleteOption: DeleteOption;
  /** 排除目录（逗号或换行分隔的原始文本，保存时原样落盘，扫描时再解析） */
  cleanImagesExcludedFolders: string;
  /** 排除目录时是否连子目录一起排除 */
  cleanImagesExcludeSubfolders: boolean;
  /** 删除完成后是否弹窗列出被删文件 */
  cleanImagesLogsModal: boolean;
  /** 保存清理附件的设置 */
  persistCleanImages(): void;
}

export function createCleanImagesState(ctx: SettingsContext): CleanImagesState {
  const plugin = ctx.plugin;
  const settings = plugin.settings.cleanImages;

  return {
    cleanImagesDeleteOption: normalizeDeleteOption(settings?.deleteOption),
    cleanImagesExcludedFolders: settings?.excludedFolders ?? "",
    cleanImagesExcludeSubfolders: settings?.excludeSubfolders === true,
    cleanImagesLogsModal: settings?.logsModal !== false,

    persistCleanImages(this: CleanImagesState): void {
      plugin.settings.cleanImages = {
        deleteOption: normalizeDeleteOption(this.cleanImagesDeleteOption),
        excludedFolders: this.cleanImagesExcludedFolders ?? "",
        excludeSubfolders: this.cleanImagesExcludeSubfolders === true,
        logsModal: this.cleanImagesLogsModal === true,
      };
      void plugin.saveSettings();
    },
  };
}
