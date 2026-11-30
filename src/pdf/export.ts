/**
 * 【PDF 生成层】
 * 渲染出的 HTML 写入临时文件 → 隐藏 BrowserWindow 打开 → Electron printToPDF，
 * 直接拿到 PDF 二进制。不弹系统打印对话框，也不影响当前 Obsidian 窗口。
 */
import type { Root } from "mdast";
import { renderHtml } from "./render";
import { addOutlines, type OutlineEntry } from "./outline";
import type { ImageResolver } from "../images/resolve";

/** A4 版心（170mm x 257mm）换算成 CSS 像素，用于把 DOM 位置映射到页码 */
const CSS_PX_PER_MM = 96 / 25.4;
const CONTENT_WIDTH_PX = 170 * CSS_PX_PER_MM;
const CONTENT_HEIGHT_PX = 257 * CSS_PX_PER_MM;
const PAGE_HEIGHT_PT = (297 / 25.4) * 72;
const MARGIN_TOP_PT = (20 / 25.4) * 72;

/** 读出所有标题的文字、层级和在页面中的纵向位置（CSS px） */
const HEADING_PROBE = `(() => Array.from(document.querySelectorAll("h1,h2,h3,h4,h5,h6")).map((h) => ({
  title: (h.textContent || "").trim(),
  level: Number(h.tagName.slice(1)),
  top: h.getBoundingClientRect().top + window.scrollY,
})))()`;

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
    width: Math.ceil(CONTENT_WIDTH_PX) + 60,
    height: 900,
    webPreferences: { javascript: true },
  });

  try {
    await win.loadFile(htmlPath);

    const pdf: Buffer = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      // Chromium 126+ 可直接按 h1~h6 生成书签；老版本（如 Obsidian 1.4 的 Electron 25）会忽略这两个参数
      generateDocumentOutline: true,
      generateTaggedPDF: true,
    });

    const bytes = new Uint8Array(pdf);
    if (hasOutlines(bytes)) {
      console.log("[obplugin] PDF 书签：使用 Chromium 原生生成");
      return bytes;
    }
    console.log("[obplugin] PDF 书签：Chromium 原生不支持，改用 pdf-lib 注入");

    const headings: { title: string; level: number; top: number }[] =
      (await win.webContents.executeJavaScript(HEADING_PROBE)) ?? [];
    if (headings.length === 0) return bytes;

    const entries: OutlineEntry[] = headings
      .filter((h) => h.title)
      .map((h) => {
        let pageIndex = Math.floor(h.top / CONTENT_HEIGHT_PX);
        let offset = h.top - pageIndex * CONTENT_HEIGHT_PX;
        // 标题靠近页底时会被 page-break-after: avoid 推到下一页
        if (pageIndex > 0 && offset > CONTENT_HEIGHT_PX - 80) {
          pageIndex += 1;
          offset = 0;
        }
        return {
          title: h.title,
          level: Math.min(Math.max(h.level, 1), 6),
          pageIndex,
          y: PAGE_HEIGHT_PT - MARGIN_TOP_PT - offset * 0.75,
        };
      });

    try {
      return await addOutlines(bytes, entries);
    } catch (error) {
      // 书签写入失败不应影响导出本身
      console.warn("[obplugin] 写入 PDF 书签失败", error);
      return bytes;
    }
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

/** PDF 里是否已经带书签大纲（Chromium 原生生成时会直接写入 /Outlines） */
function hasOutlines(bytes: Uint8Array): boolean {
  return Buffer.from(bytes).toString("latin1").includes("/Outlines");
}
