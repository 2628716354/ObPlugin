import { Notice } from "./notice";


export interface ProgressNoticeOptions {
  /** 每秒在文案末尾追加已用时（`· 12s`），长任务用 */
  showElapsed?: boolean;
}

export interface ProgressNotice {
  /** 更新当前进度文案 */
  update(text: string): void;
  /** 结束常驻提示；传 final 则替换成一条会自动消失的提示 */
  finish(final?: string, durationMs?: number): void;
}

/**
 * 长任务进度提示：右上角常驻 Notice。
 *
 * 不要用状态栏 —— 底部太不起眼；文案保持短，长文案会被 Notice 的宽度裁掉。
 * export / any-to-md / wiki 归档原来各自「new Notice(text, 0) + setMessage + hide」，
 * 统一走这里；需要计时（每秒追加 `· 12s`）时打开 `showElapsed`。
 */
export function startProgressNotice(
  initial: string,
  options: ProgressNoticeOptions = {},
): ProgressNotice {
  let text = initial;
  const started = Date.now();
  const notice = new Notice(initial, 0);
  let closed = false;

  const paint = (): void => {
    if (!options.showElapsed) {
      notice.setMessage(text);
      return;
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    notice.setMessage(`${text} · ${seconds}s`);
  };

  const ticker = options.showElapsed ? window.setInterval(paint, 1000) : null;
  paint();

  const stop = (): void => {
    if (closed) return;
    closed = true;
    if (ticker !== null) window.clearInterval(ticker);
    notice.hide();
  };

  return {
    update(next: string): void {
      text = next;
      paint();
    },
    finish(final?: string, durationMs = 6000): void {
      stop();
      if (final) new Notice(final, durationMs);
    },
  };
}
