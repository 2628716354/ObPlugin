/**
 * 【PDF 生成层】
 * 渲染出的 HTML 写入临时文件 → 隐藏 BrowserWindow 打开 → Electron printToPDF。
 * 书签大纲由 Chromium 按 h1~h6 原生生成（Obsidian 1.15 / Chromium 150 支持）。
 * 不弹系统打印对话框，也不影响当前 Obsidian 窗口。
 */
import { getNodeRequire } from "../../../core/node";
import { toError } from "../../../core/errors";
import type { Root } from "mdast";
import { renderHtml } from "./render";
import type { ImageResolver } from "../images/resolve";
import type { MissingImageReport } from "../render/walk";
import {
  buildHeaderFooterTemplate,
  DEFAULT_PDF_SETTINGS,
  hasHeaderFooter,
  toPrintMargins,
  type PdfSettings,
} from "./options";
import { injectPdfMetadata, type PdfMetadata } from "./metadata";

export interface RenderPdfResult {
  bytes: Uint8Array;
  missing: MissingImageReport[];
}

/** 加载本地 HTML 的超时（毫秒）：兜底防止 loadFile 挂起 */
const LOAD_TIMEOUT_MS = 15000;

/** Obsidian 预加载脚本会把 remote 挂到 electron 模块上，新版则来自 @electron/remote */
function getElectronRemote(): any | null {
  const req = getNodeRequire();
  if (!req) return null;

  try {
    const electron = req("electron");
    if (electron?.remote?.BrowserWindow) return electron.remote;
  } catch {
    /* 继续尝试 @electron/remote */
  }

  try {
    const remote = req("@electron/remote");
    if (remote?.BrowserWindow) return remote;
  } catch {
    /* 两种方式都不可用 */
  }

  return null;
}

export async function renderPdf(
  root: Root,
  resolver: ImageResolver,
  title: string,
  settings: PdfSettings = DEFAULT_PDF_SETTINGS,
  metadata: PdfMetadata = {},
  table?: { markdown: string; defaults: import("../../table-plus/export-meta").TablePlusDefaults },
): Promise<RenderPdfResult> {
  const { html, missing } = await renderHtml(root, resolver, title, settings, table);
  return { bytes: await printHtmlDocument(html, title, settings, metadata), missing };
}

/** 把已组装好的打印 HTML 打成 PDF（多篇合并导出直接复用，避免再拼一遍窗口逻辑） */
export async function printHtmlDocument(
  html: string,
  title: string,
  settings: PdfSettings = DEFAULT_PDF_SETTINGS,
  metadata: PdfMetadata = {},
): Promise<Uint8Array> {
  const req = getNodeRequire();
  if (!req) throw new Error("仅桌面端支持导出 PDF");

  const remote = getElectronRemote();
  if (!remote) throw new Error("当前 Electron 环境不支持生成 PDF");

  const fs = req("fs");
  const os = req("os");
  const path = req("path");

  let win: any = null;
  let dir: string | null = null;

  try {
    // 渲染、临时目录创建、HTML 写入都纳入 try：任何一步失败都走 finally 清理，
    // 避免在 %TEMP% 下泄漏 obplugin-pdf-* 目录
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "obplugin-pdf-"));
    const htmlPath = path.join(dir, "note.html");
    fs.writeFileSync(htmlPath, html, "utf8");

    win = new remote.BrowserWindow({
      show: false,
      webPreferences: { javascript: false },
    });

    await loadFileWithTimeout(win, htmlPath);
    const pdf: Buffer = await win.webContents.printToPDF(printOptions(settings, title));
    // 文档属性：Chromium 只填标题，作者 / 主题 / 关键词靠追加增量更新段补上
    return injectPdfMetadata(new Uint8Array(pdf), metadata);
  } finally {
    if (win) {
      try {
        win.destroy();
      } catch {
        /* 窗口已销毁 */
      }
    }
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* 临时目录清理失败可忽略 */
      }
    }
  }
}

/**
 * printToPDF 参数：页面尺寸与页边距都显式下发。
 *
 * 不要开 preferCSSPageSize —— 开了之后 Chromium 以 CSS `@page` 为准、忽略 margins，
 * 页眉页脚就失去可用的页边距空间。`@page`（预览用）与这里的参数来自同一份设置，
 * 因此两侧尺寸始终一致。
 */
function printOptions(settings: PdfSettings, title: string): Record<string, unknown> {
  return {
    pageSize: settings.pageSize,
    margins: toPrintMargins(settings),
    printBackground: settings.printBackground,
    // 两个模板都空时整块关掉，避免页边距里出现空白条
    displayHeaderFooter: hasHeaderFooter(settings),
    // 模板必须传：displayHeaderFooter 为 true 而模板缺省时，Chromium 会打印默认的标题/日期
    headerTemplate: buildHeaderFooterTemplate(settings.header, title),
    footerTemplate: buildHeaderFooterTemplate(settings.footer, title),
    // 按 h1~h6 生成 PDF 书签大纲（Chromium 126+ 支持）
    generateDocumentOutline: true,
    generateTaggedPDF: true,
  };
}

/** 加载本地 HTML，带 did-fail-load 事件与超时保护，避免加载失败时挂起 */
function loadFileWithTimeout(win: any, htmlPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`加载 HTML 超时（${LOAD_TIMEOUT_MS}ms）`));
    }, LOAD_TIMEOUT_MS);

    const cleanup = (): void => {
      clearTimeout(timer);
      // once 监听在成功/超时路径不会被移除，会跟着 win 一起滞留；这里统一摘掉
      if (typeof win.webContents.removeListener === "function") {
        win.webContents.removeListener("did-fail-load", onFail);
      }
    };
    const onFail = (
      _event: unknown,
      code: number,
      description: string,
      _url: string,
      isMainFrame: boolean,
    ): void => {
      // 只处理主框架失败；子资源失败（极少数情况）不应让整次导出失败
      if (isMainFrame === false) return;
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`加载 HTML 失败：${description}（${code}）`));
    };
    win.webContents.on("did-fail-load", onFail);

    win.loadFile(htmlPath).then(
      () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(toError(error));
      },
    );
  });
}
