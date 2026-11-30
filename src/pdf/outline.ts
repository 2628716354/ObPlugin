/**
 * 【PDF 书签注入】
 * Chromium（Electron 25 / Chrome 114）的 printToPDF 不支持 generateDocumentOutline，
 * 所以生成后用 pdf-lib 以底层对象的方式补写 /Outlines 书签树，让阅读器左侧出现目录。
 */
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
} from "pdf-lib";

export interface OutlineEntry {
  title: string;
  /** 1~6，对应 h1~h6 */
  level: number;
  /** 目标页序号（从 0 开始） */
  pageIndex: number;
  /** 目标纵向坐标（PDF 坐标，单位 pt） */
  y: number;
}

interface OutlineNode {
  entry: OutlineEntry;
  children: OutlineNode[];
  ref?: PDFRef;
}

export async function addOutlines(bytes: Uint8Array, entries: OutlineEntry[]): Promise<Uint8Array> {
  if (entries.length === 0) return bytes;

  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = doc.getPages();
  if (pages.length === 0) return bytes;

  const context = doc.context;

  // 按标题层级组建树结构
  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];
  for (const entry of entries) {
    const node: OutlineNode = { entry, children: [] };
    while (stack.length > 0 && stack[stack.length - 1].entry.level >= entry.level) {
      stack.pop();
    }
    if (stack.length > 0) stack[stack.length - 1].children.push(node);
    else roots.push(node);
    stack.push(node);
  }

  const rootRef = context.nextRef();

  const build = (nodes: OutlineNode[], parentRef: PDFRef): { first?: PDFRef; last?: PDFRef; count: number } => {
    const dicts: PDFDict[] = [];
    const refs: PDFRef[] = [];
    let descendants = 0;

    for (const node of nodes) {
      const ref = context.nextRef();
      node.ref = ref;
      refs.push(ref);

      const sub = build(node.children, ref);
      descendants += 1 + sub.count;

      const page = pages[Math.min(Math.max(node.entry.pageIndex, 0), pages.length - 1)];
      const dest = context.obj([
        page.ref,
        PDFName.of("FitH"),
        PDFNumber.of(Math.max(0, node.entry.y)),
      ]) as PDFArray;

      const dict = context.obj({
        Title: PDFHexString.fromText(node.entry.title),
        Parent: parentRef,
        Dest: dest,
      }) as PDFDict;

      if (sub.first !== undefined && sub.last !== undefined) {
        dict.set(PDFName.of("First"), sub.first);
        dict.set(PDFName.of("Last"), sub.last);
        dict.set(PDFName.of("Count"), PDFNumber.of(sub.count));
      }

      context.assign(ref, dict);
      dicts.push(dict);
    }

    // 同层兄弟之间串联 Prev / Next，阅读器据此排序
    for (let index = 0; index < dicts.length; index++) {
      if (index > 0) dicts[index].set(PDFName.of("Prev"), refs[index - 1]);
      if (index < dicts.length - 1) dicts[index].set(PDFName.of("Next"), refs[index + 1]);
    }

    return { first: refs[0], last: refs[refs.length - 1], count: descendants };
  };

  const root = build(roots, rootRef);
  context.assign(
    rootRef,
    context.obj({
      Type: PDFName.of("Outlines"),
      First: root.first as PDFRef,
      Last: root.last as PDFRef,
      Count: PDFNumber.of(root.count),
    }),
  );

  doc.catalog.set(PDFName.of("Outlines"), rootRef);
  // 打开文档时让阅读器默认展开书签栏
  doc.catalog.set(PDFName.of("PageMode"), PDFName.of("UseOutlines"));

  return doc.save({ useObjectStreams: false });
}
