/**
 * 「清理未引用附件」功能：找出 Vault 里没有被任何笔记引用到的图片 / 附件并删除。
 *
 * 判定方式：`metadataCache.resolvedLinks` 汇总出「被引用到的目标路径」，
 * 与 `vault.getFiles()` 里的文件做差集。双链、嵌入、Markdown 链接、
 * 未在笔记里出现但被 canvas / 其它 md 引用的文件都在 resolvedLinks 里，因此不会误删。
 *
 * 两个入口：命令「清理未引用的图片 / 全部附件」，外加一个功能区图标（默认用图片那条）。
 * 删除去向由设置决定：Obsidian 回收站（默认）/ 系统回收站 / 永久删除；永久删除必须二次确认。
 */
import { TFile, type App } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { errorMessage } from "../../core/errors";
import { formatFileSize } from "../../core/format";
import { confirmAction } from "../../core/ui/confirm-modal";
import {
  collectReferencedPaths,
  computeUnused,
  normalizeDeleteOption,
  parseExcludedFolders,
  type CandidateFile,
  type CleanKind,
  type DeleteOption,
} from "./core";
import { cleanImagesSettingsCard } from "./settings-card";

import { Modal } from "../../core/ui/modal";
import { Notice } from "../../core/ui/notice";
const IMAGE_COMMAND = "clean-unused-images";
const ATTACHMENT_COMMAND = "clean-unused-attachments";

/** 永久删除确认里最多列几个文件名（再多就只报数量） */
const PREVIEW_LIMIT = 8;

/** 删除清单弹窗最多列多少行：几千个文件一次性铺进 DOM 会卡 */
const LOG_LIMIT = 300;

/** 清理结果 */
interface CleanResult {
  deleted: TFile[];
  bytes: number;
  failures: string[];
}

/** 把 Vault 里的文件转成纯逻辑层用的候选列表 */
function candidates(app: App): CandidateFile[] {
  return app.vault.getFiles().map((file) => ({
    path: file.path,
    size: file.stat?.size ?? 0,
  }));
}

/** 被任何笔记引用到的目标路径集合 */
function referencedPaths(app: App): Set<string> {
  return collectReferencedPaths(app.metadataCache.resolvedLinks);
}

/** 删除去向的中文说明（提示与确认框共用） */
function optionLabel(option: DeleteOption): string {
  if (option === "system-trash") return "系统回收站";
  if (option === "permanent") return "永久删除";
  return "Obsidian 回收站";
}

/** 确认框里的文件预览：前若干条路径，超出部分只报数量 */
function previewLines(files: readonly TFile[]): string {
  const lines = files.slice(0, PREVIEW_LIMIT).map((file) => `· ${file.path}`);
  if (files.length > PREVIEW_LIMIT) lines.push(`· …另有 ${files.length - PREVIEW_LIMIT} 个`);
  return lines.join("\n");
}

/** 逐个删除；单个失败不影响其余文件，失败项收集起来一起提示 */
async function deleteFiles(
  app: App,
  files: readonly TFile[],
  option: DeleteOption,
): Promise<CleanResult> {
  const result: CleanResult = { deleted: [], bytes: 0, failures: [] };
  for (const file of files) {
    try {
      if (option === "permanent") await app.vault.delete(file);
      else await app.vault.trash(file, option === "system-trash");
      result.deleted.push(file);
      result.bytes += file.stat?.size ?? 0;
    } catch (error) {
      result.failures.push(`${file.path}：${errorMessage(error)}`);
    }
  }
  return result;
}

/** 删除清单弹窗：把这次动过的文件列出来，避免「删了什么」事后说不清 */
class CleanLogModal extends Modal {
  constructor(
    app: App,
    private readonly heading: string,
    private readonly lines: readonly string[],
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.heading);
    const list = this.contentEl.createEl("ul");
    for (const line of this.lines) list.createEl("li", { text: line });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** 删除并汇报：先 Notice 汇总，按设置再弹清单 */
async function runDelete(
  plugin: FeatureHost,
  files: readonly TFile[],
  option: DeleteOption,
  label: string,
): Promise<void> {
  const settings = plugin.settings.cleanImages;
  const result = await deleteFiles(plugin.app, files, option);

  if (result.deleted.length > 0) {
    new Notice(
      `已清理 ${result.deleted.length} 个未引用的${label}（${formatFileSize(result.bytes)} · ${optionLabel(option)}）`,
      8000,
    );
  } else {
    new Notice(`没有成功删除任何${label}`, 8000);
  }

  if (result.failures.length > 0) {
    new Notice(
      `${result.failures.length} 个${label}删除失败：${result.failures[0]}${
        result.failures.length > 1 ? "（其余见控制台）" : ""
      }`,
      12000,
    );
    console.error("[obplugin] 清理未引用附件失败", result.failures);
  }

  if (result.deleted.length > 0 && settings?.logsModal !== false) {
    const lines = result.deleted
      .slice(0, LOG_LIMIT)
      .map((file) => `${file.path}（${formatFileSize(file.stat?.size ?? 0)}）`);
    if (result.deleted.length > LOG_LIMIT) {
      lines.push(`…另有 ${result.deleted.length - LOG_LIMIT} 个未列出`);
    }
    new CleanLogModal(
      plugin.app,
      `已删除 ${result.deleted.length} 个未引用的${label}（${formatFileSize(result.bytes)}）`,
      lines,
    ).open();
  }
}

/** 扫描 + 确认 + 删除的主流程 */
async function clean(plugin: FeatureHost, kind: CleanKind): Promise<void> {
  const settings = plugin.settings.cleanImages;
  const option = normalizeDeleteOption(settings?.deleteOption);
  const label = kind === "image" ? "图片" : "附件";

  let unused: CandidateFile[];
  try {
    unused = computeUnused(candidates(plugin.app), {
      kind,
      referenced: referencedPaths(plugin.app),
      excludedFolders: parseExcludedFolders(settings?.excludedFolders ?? ""),
      includeSubfolders: settings?.excludeSubfolders === true,
    });
  } catch (error) {
    new Notice(`扫描失败：${errorMessage(error)}`, 10000);
    return;
  }

  if (unused.length === 0) {
    new Notice(`所有${label}都在使用中，没有可清理的文件`, 5000);
    return;
  }

  // 二次取回 TFile：扫描结果只有路径，删除要用真实文件对象（期间被删掉的就跳过）
  const targets = unused
    .map((file) => plugin.app.vault.getAbstractFileByPath(file.path))
    .filter((file): file is TFile => file instanceof TFile);
  if (targets.length === 0) {
    new Notice(`${label}列表已变化，没有可清理的文件`, 6000);
    return;
  }

  const bytes = targets.reduce((sum, file) => sum + (file.stat?.size ?? 0), 0);
  const summary = `共 ${targets.length} 个${label}，合计 ${formatFileSize(bytes)}`;

  if (option === "permanent") {
    confirmAction(plugin.app, {
      title: `永久删除 ${targets.length} 个未引用的${label}？`,
      message: `${summary}\n以下文件会被永久删除，无法从回收站恢复：\n${previewLines(targets)}`,
      cta: "永久删除",
      onConfirm: () => void runDelete(plugin, targets, option, label),
    });
    return;
  }

  await runDelete(plugin, targets, option, label);
}

function register(plugin: FeatureHost): FeatureRegistration {
  plugin.addCommand({
    id: IMAGE_COMMAND,
    name: "清理未引用的图片",
    callback: () => void clean(plugin, "image"),
  });
  plugin.addCommand({
    id: ATTACHMENT_COMMAND,
    name: "清理未引用的附件",
    callback: () => void clean(plugin, "attachment"),
  });
  // 图标查过 obsidian.asar：`trash-2` 是 Lucide 内置图标，写错名字会静默渲染成空白
  const ribbon = plugin.addRibbonIcon("trash-2", "清理未引用的图片", () =>
    void clean(plugin, "image"),
  );

  return {
    dispose: () => {
      // 撤销用未加前缀的原始 id（addCommand 会就地给 id 加前缀）
      plugin.removeCommand(IMAGE_COMMAND);
      plugin.removeCommand(ATTACHMENT_COMMAND);
      ribbon.remove();
    },
  };
}

export const cleanImagesFeature: FeatureModule = {
  id: "clean-images",
  name: "清理附件",
  register,
  settingsCard: cleanImagesSettingsCard,
};
