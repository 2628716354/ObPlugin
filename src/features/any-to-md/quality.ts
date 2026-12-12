/**
 * 修复结果的**本地结构校验**：不花 token 就能判断模型有没有真把稿子修好。
 *
 * 校验按「段」做（与 `splitForRewrite` 的分段一致），每条规则都对着实测到的
 * PDF 打印稿症状写：代码被拍平、每行一段、页码页眉残留、"复制代码" 按钮残留、
 * "一、" 这种纯文本标题没升成 #。
 *
 * 只做结构判断，不评价语义；判出不达标时由调用方带着问题清单重试一次。
 * 纯函数，不依赖 obsidian / DOM，可单测。
 */

/** 五项结构缺陷 */
export type QualityIssueId =
  | "unfenced-code"
  | "page-noise"
  | "copy-button"
  | "plain-heading"
  | "wrapped-lines";

export interface QualityIssue {
  id: QualityIssueId;
  /** 给用户看的一句话（重试提示词里也用这条） */
  label: string;
}

/** 代码行的粗略特征（只在围栏外扫，用来发现"被拍平的代码"） */
const CODE_LIKE =
  /^\s*(?:export\s+)?(?:async\s+)?(?:function|const|let|var|class|interface|type|import|return|if|for|while|switch|try)\b|=>|[;{}]\s*$/;

/** 句末标点（中英文）；没有这些结尾的行大概率是被硬换行切断的 */
const SENTENCE_END = /[。！？；：，、,.!?;:"'”"』】)）`]$/;

/** 页码行：`1 / 14`、`- 3 -` */
const PAGE_NUMBER = /^\s*(?:[-–—]\s*)?\d+\s*\/\s*\d+\s*(?:[-–—])?\s*$/;

/** 打印时间戳行：`2026/12/12 16:16` */
const PRINT_STAMP = /^\s*\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?\s*$/;

/** 网页复制按钮 / 代码块标签残留 */
const COPY_NOISE = /复制代码|代码解读/;

/** 纯文本编号标题：`一、`、`（一）`、`1.1 ` */
const PLAIN_HEADING = /^\s*(?:[一二三四五六七八九十百]+、|（[一二三四五六七八九十]+）|\d+(?:\.\d+)+\s+\S)/;

/** Markdown 标题行 */
const MD_HEADING = /^\s*#{1,6}\s+\S/;

/** 块级起始标记：带这些前缀的行不是正文段落，不参与"硬换行"统计 */
const BLOCK_START = /^\s*(?:[-*+>]|\d+\.\s|#{1,6}\s|\||<)/;

/** 把文本按 ``` 围栏拆成"围栏内 / 围栏外"两堆，并统计围栏标记数量 */
function splitFences(text: string): { outside: string[]; fences: number } {
  const outside: string[] = [];
  let inFence = false;
  let fences = 0;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      fences += 1;
      inFence = !inFence;
      continue;
    }
    if (!inFence) outside.push(line);
  }
  return { outside, fences };
}

/**
 * 扫一段 Markdown 的结构缺陷。
 * 既能扫整篇（流水线用来判断"要不要修"），也能扫分段（修复后校验单段）。
 * 围栏数量为奇数时说明这段从半截代码开始（分段切的），此时不做代码判定，避免误报。
 */
export function inspectMarkdown(text: string): QualityIssue[] {
  const issues: QualityIssue[] = [];
  if (!text.trim()) return issues;

  const { outside, fences } = splitFences(text);
  const balanced = fences % 2 === 0;

  // 围栏外的代码样行：有代码特征、却完全没有 ``` 围栏 → 被拍平了
  if (fences === 0 && outside.some((line) => CODE_LIKE.test(line))) {
    issues.push({ id: "unfenced-code", label: "代码没用 ``` 围栏包起来（仍是被拍平的普通行）" });
  }

  if (outside.some((line) => PAGE_NUMBER.test(line) || PRINT_STAMP.test(line))) {
    issues.push({ id: "page-noise", label: "还留着页码 / 打印时间戳" });
  }

  if (COPY_NOISE.test(text)) {
    issues.push({ id: "copy-button", label: '还留着「复制代码 / 代码解读」这类按钮文字' });
  }

  const hasHeading = outside.some((line) => MD_HEADING.test(line));
  if (!hasHeading && outside.some((line) => PLAIN_HEADING.test(line))) {
    issues.push({ id: "plain-heading", label: "「一、」「1.1」这类编号标题没升成 # 分级标题" });
  }

  // 段落被硬换行拆碎：大部分正文行都没有句末标点，也没有块级前缀
  if (balanced) {
    const lines = outside.filter(
      (line) => line.trim().length >= 10 && !BLOCK_START.test(line) && !CODE_LIKE.test(line),
    );
    const cut = lines.filter((line) => !SENTENCE_END.test(line.trim()));
    if (lines.length >= 6 && cut.length / lines.length >= 0.6) {
      issues.push({ id: "wrapped-lines", label: "正文还是被硬换行拆成一行一段，没有合并成自然段落" });
    }
  }

  return issues;
}

/** 重试提示词里的「上一版仍有这些问题」清单 */
export function issueLines(issues: QualityIssue[]): string[] {
  return issues.map((issue) => issue.label);
}

/** 汇总文案（写盘提示 / Notice 用，最多列三条） */
export function issueSummary(issues: QualityIssue[]): string {
  return issues
    .slice(0, 3)
    .map((issue) => issue.label)
    .join("；");
}
