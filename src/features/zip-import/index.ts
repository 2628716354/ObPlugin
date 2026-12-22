/**
 * 「压缩包导入」功能：把含 Markdown + 图片的 zip 导入当前 Vault。
 *
 * 两个入口：
 * - 命令面板「导入压缩包：Markdown 到根目录，附件到附件目录」→ 弹系统文件选择器；
 * - 文件列表右键 `.zip` → 「压缩包导入：Markdown 与附件」。
 *
 * 落盘规则与链接改写都收敛在 `core.ts` 的纯函数里；这里只负责读配置、解压与写盘。
 * 附件目录直接读 Obsidian 自己的「附件默认存放路径」（attachmentFolderPath），
 * 不额外造一套配置，避免和宿主设置打架。
 */
import { TFile, type App } from "obsidian";
import { unzipSync } from "fflate";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { errorMessage } from "../../core/errors";
import { ensureParentFolder } from "../../core/vault-fs";
import { fileExtension } from "../../core/paths";
import { startProgressNotice } from "../../core/ui/progress-notice";
import { Modal } from "../../core/ui/modal";
import { Notice } from "../../core/ui/notice";
import { planZipImport, resolveAttachmentFolder, type ZipEntry } from "./core";
import { zipImportSettingsCard } from "./settings-card";

/** 读取 Obsidian 的「附件默认存放路径」并归一化成 Vault 相对目录 */
export async function readAttachmentFolder(app: App): Promise<string> {
  const vault = app.vault as unknown as { getConfig?: (key: string) => unknown };
  let raw: unknown;
  if (typeof vault.getConfig === "function") {
    try {
      raw = vault.getConfig("attachmentFolderPath");
    } catch {
      raw = undefined;
    }
  }
  // 老版本 / 移动端 / getConfig 不认这个 key 时兜底读 .obsidian/app.json
  if (typeof raw !== "string" || !raw.trim()) {
    try {
      const text = await app.vault.adapter.read(".obsidian/app.json");
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (typeof parsed.attachmentFolderPath === "string") {
        raw = parsed.attachmentFolderPath;
      }
    } catch {
      /* 读不到就按 Vault 根目录处理 */
    }
  }
  return resolveAttachmentFolder(typeof raw === "string" ? raw : "");
}

/** 设置卡片上显示的附件目录文案；失败也要给出可诊断的结果，不能永远停在「读取中」 */
export async function attachmentFolderLabel(app: App): Promise<string> {
  try {
    const folder = await readAttachmentFolder(app);
    return folder ? folder : "Vault 根目录（未指定子文件夹）";
  } catch (error) {
    return `读取失败：${errorMessage(error)}`;
  }
}

/**
 * 选择压缩包：用自研弹窗里的**可见**文件输入框。
 *
 * 之前用隐藏 input + `input.click()`，在 Obsidian 设置面板里不弹系统文件框
 * （点按钮看起来「没反应」）；让用户直接点可见输入框最稳，也顺便说明导入规则。
 */
class ZipImportModal extends Modal {
  private settled = false;

  constructor(
    app: App,
    private readonly onPick: (file: File) => void,
    private readonly onDismiss: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText("选择压缩包");
    this.contentEl.createEl("p", {
      text: "包内 Markdown 会放到 Vault 根目录，图片等附件放到 Obsidian 指定的附件目录，并自动改写图片链接。",
    });
    // 用弹窗所在窗口的 document 创建，兼容弹窗窗口（popout）
    const input = this.contentEl.ownerDocument.createElement("input");
    input.type = "file";
    input.accept = ".zip,application/zip,application/x-zip-compressed";
    this.contentEl.appendChild(input);
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return;
      this.settled = true;
      this.close();
      this.onPick(file);
    });
  }

  onClose(): void {
    if (!this.settled) this.onDismiss();
    this.contentEl.empty();
  }
}

/** 弹出选择弹窗，返回用户选中的 .zip；取消返回 null */
export function pickZipFile(app: App): Promise<File | null> {
  return new Promise((resolve) => {
    new ZipImportModal(
      app,
      (file) => resolve(file),
      () => resolve(null),
    ).open();
  });
}

/** 把二进制附件安全转成 ArrayBuffer 供 adapter.write 使用 */
function toArrayBuffer(data: Uint8Array): ArrayBuffer {
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

/** 解压 + 规划 + 落盘；返回导入统计 */
export async function importZipBytes(
  app: App,
  bytes: Uint8Array,
  label: string,
): Promise<{ markdownCount: number; attachmentCount: number; unresolvedCount: number }> {
  const progress = startProgressNotice(`压缩包导入 · 解析 ${label}`, { showElapsed: true });
  try {
    const entries: ZipEntry[] = Object.entries(unzipSync(bytes)).map(([name, data]) => ({
      name,
      data,
    }));
    const attachmentFolder = await readAttachmentFolder(app);
    const existing = new Set(app.vault.getFiles().map((file) => file.path));
    const plan = planZipImport(entries, {
      attachmentFolder,
      exists: (path) => existing.has(path),
    });
    if (plan.markdown.length === 0) {
      throw new Error("压缩包里没有找到 .md 文件，未写入任何内容");
    }

    const total = plan.attachments.length + plan.markdown.length;
    let done = 0;
    progress.update(`压缩包导入 · 写入 0/${total}`);
    for (const file of plan.attachments) {
      await ensureParentFolder(app, file.path);
      await app.vault.adapter.writeBinary(file.path, toArrayBuffer(file.data));
      done += 1;
      progress.update(`压缩包导入 · 写入 ${done}/${total}`);
    }
    for (const file of plan.markdown) {
      await ensureParentFolder(app, file.path);
      await app.vault.adapter.write(file.path, file.content);
      done += 1;
      progress.update(`压缩包导入 · 写入 ${done}/${total}`);
    }

    const unresolved = plan.unresolvedLinks;
    if (unresolved.length > 0) {
      console.warn(
        `[obplugin] 压缩包导入有 ${unresolved.length} 处图片链接未匹配到包内附件：`,
        unresolved.slice(0, 20),
      );
    }
    const tail = unresolved.length > 0 ? `，${unresolved.length} 处图片未找到附件` : "";
    progress.finish(`已导入 ${plan.markdown.length} 篇 Markdown、${plan.attachments.length} 个附件${tail}`, 8000);
    return {
      markdownCount: plan.markdown.length,
      attachmentCount: plan.attachments.length,
      unresolvedCount: unresolved.length,
    };
  } catch (error) {
    progress.finish(`压缩包导入失败：${errorMessage(error)}`, 10000);
    throw error;
  }
}

/** 从命令面板 / 设置卡片打开文件选择器并导入 */
export async function openZipImportPicker(app: App): Promise<void> {
  const file = await pickZipFile(app);
  if (!file) return;
  try {
    await importZipBytes(app, new Uint8Array(await file.arrayBuffer()), file.name);
  } catch (error) {
    new Notice(`压缩包导入失败：${errorMessage(error)}`, 10000);
  }
}

/** 从 Vault 文件列表右键菜单导入 .zip */
async function importZipFromVaultFile(app: App, file: TFile): Promise<void> {
  try {
    const bytes = new Uint8Array(await app.vault.readBinary(file));
    await importZipBytes(app, bytes, file.name);
  } catch (error) {
    new Notice(`压缩包导入失败：${errorMessage(error)}`, 10000);
  }
}

function register(plugin: FeatureHost): FeatureRegistration {
  plugin.addCommand({
    id: "import-zip-markdown",
    name: "导入压缩包：Markdown 到根目录，附件到附件目录",
    callback: () => void openZipImportPicker(plugin.app),
  });

  // 走能力登记表：右键菜单项出现在卡片齿轮的能力清单里，可隐藏 / 改名 / 换图标
  plugin.addMenuItem({
    id: "zip-import",
    title: "压缩包导入：Markdown 与附件",
    icon: "archive",
    match: (file) => file instanceof TFile && fileExtension(file.path) === "zip",
    run: (file) => {
      if (file instanceof TFile) void importZipFromVaultFile(plugin.app, file);
    },
  });

  return { dispose: () => undefined };
}

export const zipImportFeature: FeatureModule = {
  id: "zip-import",
  name: "压缩包导入",
  register,
  settingsCard: zipImportSettingsCard,
};
