/**
 * 【PDF 生成层】
 * 渲染出的 HTML 写入临时文件 → 隐藏 BrowserWindow 打开 → Electron printToPDF。
 * 书签大纲由 Chromium 按 h1~h6 原生生成（Obsidian 1.15 / Chromium 150 支持）。
 * 不弹系统打印对话框，也不影响当前 Obsidian 窗口。
 */
import type { Root } from "mdast";
import { renderHtml } from "./render";
import type { ImageResolver } from "../images/resolve";

type NodeRequire = (id: string) => any;

function getNodeRequire(): NodeRequire | null {
  const customWindow = window as unknown as { require?: NodeRequire };
  return typeof customWindow.require === "function" ? customWindow.require : null;
}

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

export async function renderPdf(root: Root, resolver: ImageResolver, title: string): Promise<Uint8Array> {
  const req = getNodeRequire();
  if (!req) throw new Error("仅桌面端支持导出 PDF");

  const remote = getElectronRemote();
  if (!remote) throw new Error("当前 Electron 环境不支持生成 PDF");

  const fs = req("fs");
  const os = req("os");
  const path = req("path");

  const html = await renderHtml(root, resolver, title);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "obplugin-pdf-"));
  const htmlPath = path.join(dir, "note.html");
  fs.writeFileSync(htmlPath, html, "utf8");

  const win = new remote.BrowserWindow({
    show: false,
    webPreferences: { javascript: false },
  });

  try {
    await win.loadFile(htmlPath);
    const pdf: Buffer = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      // 按 h1~h6 生成 PDF 书签大纲（Chromium 126+ 支持）
      generateDocumentOutline: true,
      generateTaggedPDF: true,
    });
    return new Uint8Array(pdf);
  } finally {
    try {
      win.destroy();
    } catch {
      /* 窗口已销毁 */
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败可忽略 */
    }
  }
}
