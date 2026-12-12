/**
 * 本地确定性排版：不调模型，按规则把「PDF 打印稿」整理成可用的 Markdown。
 *
 * 为什么需要它：PDF 转出来的常见形态是——每行一段、代码被拍平、标题是纯文本「一、」、
 * 满页「1 / 14」页码、网页复制按钮残渣。这些都能用规则确定性地修掉，而且**不花 token、
 * 不依赖模型能力**；模型不行时（原样返回 / 报错）至少还有一份能看的稿子。
 *
 * 只做机械变换：删噪音、升标题、合并被硬换行拆碎的正文、把连续代码行包进围栏。
 * 不改写句子、不删内容（重复段落交给 AI）。纯函数，可单测。
 */

/** 页码行：`1 / 14`、`- 3 -` */
const PAGE_NUMBER = /^\s*(?:[-–—]\s*)?\d+\s*\/\s*\d+\s*(?:[-–—])?\s*$/;

/** 打印时间戳行：`2026/12/12 16:16` */
const PRINT_STAMP = /^\s*\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?\s*$/;

/** 网页按钮残渣：`代码解读复制代码function ...` 只留后半截 */
const COPY_NOISE_PREFIX = /^(?:代码解读)?复制代码\s*/;

/** 纯文本一级标题：`一、渲染技术选型` */
const PLAIN_H2 = /^[一二三四五六七八九十百]+、\s*/;

/** 纯文本二级标题：`（一）坐标系`、`1.1 坐标换算` */
const PLAIN_H3 = /^(?:（[一二三四五六七八九十百]+）|\d+\.\d+(?:\.\d+)?)\s*/;

/** 代码起始行：关键字开头、调用/赋值、标签开头 */
const CODE_START =
  /^(?:export\s+)?(?:async\s+)?(?:function|const|let|var|class|interface|type|import|return|if|else|for|while|switch|case|try|catch|await|new)\b|^[\w$.]+(?:\.[\w$]+)*(?:\s*\([^)]*\))?\s*=\s*\S|^[\w$.]+\s*\([^)]*\)\s*[:{[]|^<\/?[a-zA-Z][\w-]*/;

/** 代码续行：缩进、注释、对象属性、以括号/符号结尾 */
const CODE_CONTINUE =
  /^\s{2,}\S|^(?:\/\/|\/\*|\*)|\S[;{}()[\],]\s*$|=>\s*$|^\s*[{}()\]]|^[\w$]+\s*:\s*\S/;

/** 句末标点（中英文）：到这儿就切段 */
const SENTENCE_END = /[。！？；：…」』】）"',.!?;:]\s*$/;

export interface LocalFormatResult {
  markdown: string;
  /** 改动的行/块数，用于日志与提示 */
  changes: number;
}

/** 这一行像代码的开头吗 */
function isCodeStart(line: string): boolean {
  if (CODE_START.test(line)) return true;
  // 截断在一半的代码行：有 ; 且含 = 或函数调用括号
  return /[;]\s*$/.test(line) && /[=([{]/.test(line);
}

/** 这一行还是代码的延续吗 */
function isCodeContinue(line: string): boolean {
  return isCodeStart(line) || CODE_CONTINUE.test(line);
}

/** 代码块语言：看主要特征，猜不出就给空 */
function guessLanguage(code: string): string {
  if (/<\/?[a-zA-Z][\w-]*[\s/>]/.test(code)) return "html";
  // 先判 ts：对象字面量里的 `x: number;` 也会命中 css 的 "属性: 值;"，顺序不能反
  if (/\b(?:function|const|let|var|interface|type|import|export|class|=>)\b|:\s*(?:number|string|boolean|any)\b/.test(code)) {
    return "ts";
  }
  if (/(?:^|\s)[.#][\w-]+\s*\{|^\s*[a-zA-Z-]+\s*:\s*[^;{]+;/m.test(code)) return "css";
  return "";
}

/** 把被硬换行拆碎的正文接回去：中文直接相连，英文之间补空格 */
function joinProse(lines: readonly string[]): string {
  let text = "";
  for (const line of lines) {
    const piece = line.trim();
    if (!piece) continue;
    if (!text) {
      text = piece;
      continue;
    }
    const tail = text[text.length - 1];
    const head = piece[0];
    const betweenWords = /[A-Za-z0-9)\]]/.test(tail) && /[A-Za-z0-9([]/.test(head);
    text += betweenWords ? ` ${piece}` : piece;
  }
  return text;
}

/**
 * 整理一份转换结果。
 * 已有 ``` 围栏的内容原样保留（说明转换器/模型已经处理过，不要再动）。
 */
export function formatLocally(markdown: string): LocalFormatResult {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let changes = 0;
  let prose: string[] = [];
  let inFence = false;

  const flushProse = (): void => {
    if (prose.length === 0) return;
    const text = joinProse(prose);
    prose = [];
    if (!text) return;
    out.push(text, "");
  };

  // 运行页眉：PDF 每页都会印一遍文章标题，同一行出现 3 次以上只留第一次
  const repeated = new Map<string, number>();
  for (const rawLine of lines) {
    const text = rawLine.trim();
    if (text && text.length <= 60) repeated.set(text, (repeated.get(text) ?? 0) + 1);
  }
  const seenHeader = new Set<string>();

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index].replace(/\s+$/, "");
    const trimmed = rawLine.trim();

    // 已有围栏：整段原样搬运，避免把手工/模型修好的代码再接一次
    if (trimmed.startsWith("```")) {
      flushProse();
      out.push(trimmed);
      inFence = !inFence;
      // 闭合围栏后补空行，避免和紧跟的正文粘在一起
      if (!inFence) out.push("");
      continue;
    }
    if (inFence) {
      out.push(rawLine);
      continue;
    }

    // 空行只当"软分隔"：PDF 稿每行之间都有空行，不能据此切段
    if (!trimmed) continue;

    // 打印噪音：页码、时间戳
    if (PAGE_NUMBER.test(trimmed) || PRINT_STAMP.test(trimmed)) {
      flushProse();
      changes += 1;
      continue;
    }

    // 复制按钮残渣：只去掉前缀，后面的代码要留
    let line = trimmed;
    if (COPY_NOISE_PREFIX.test(line)) {
      line = line.replace(COPY_NOISE_PREFIX, "").trim();
      changes += 1;
      if (!line) continue;
    }

    // 重复出现的行（每页页眉 / 页脚）：只保留第一次
    if (
      (repeated.get(line) ?? 0) >= 3 &&
      line.length <= 60 &&
      !isCodeStart(line) &&
      !isCodeContinue(line)
    ) {
      if (seenHeader.has(line)) {
        flushProse();
        changes += 1;
        continue;
      }
      seenHeader.add(line);
    }

    // 已经是块级 Markdown（标题 / 列表 / 引用 / 表格 / 分隔线）：原样保留，别跟正文粘一起
    if (/^#{1,6}\s+\S/.test(line) || /^(?:[-*+]\s|\d+\.\s|>|\||-{3,}\s*$)/.test(line)) {
      flushProse();
      out.push(line, "");
      continue;
    }

    // 纯文本标题 → # 分级
    if (PLAIN_H2.test(line)) {
      flushProse();
      out.push(`## ${line}`, "");
      changes += 1;
      continue;
    }
    if (PLAIN_H3.test(line)) {
      flushProse();
      out.push(`### ${line}`, "");
      changes += 1;
      continue;
    }

    // 连续代码行 → 围栏
    if (isCodeStart(line)) {
      flushProse();
      const code: string[] = [line];
      let cursor = index + 1;
      while (cursor < lines.length) {
        const candidate = lines[cursor].replace(/\s+$/, "");
        const candidateTrimmed = candidate.trim();
        if (!candidateTrimmed) {
          // 允许代码中间有空行，但要确认后面还有代码
          let lookahead = cursor + 1;
          while (lookahead < lines.length && !lines[lookahead].trim()) lookahead += 1;
          if (
            lookahead < lines.length &&
            isCodeContinue(lines[lookahead].trim().replace(COPY_NOISE_PREFIX, ""))
          ) {
            code.push("");
            cursor += 1;
            continue;
          }
          break;
        }
        if (!isCodeContinue(candidateTrimmed.replace(COPY_NOISE_PREFIX, ""))) break;
        code.push(candidateTrimmed.replace(COPY_NOISE_PREFIX, ""));
        cursor += 1;
      }
      out.push(`\`\`\`${guessLanguage(code.join("\n"))}`, ...code, "```", "");
      changes += 1;
      index = cursor - 1;
      continue;
    }

    // 普通正文：攒到句末标点再落一段
    prose.push(line);
    if (SENTENCE_END.test(line) || joinProse(prose).length > 400) flushProse();
  }

  flushProse();

  // 收尾：去掉多余空行
  const normalized = out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // 只要最终文本跟原来不同就至少记 1 处改动（合并段落这类没法逐行计数）
  const changed = normalized !== markdown.replace(/\r\n?/g, "\n").trim();
  return { markdown: normalized, changes: changed ? Math.max(changes, 1) : changes };
}
