/**
 * 运行时下载器：Node https 分块下载，支持重定向、镜像回退、进度与取消。
 */
import { getNodeRequire } from "../../../core/node";
import { toError } from "../../../core/errors";

export interface DownloadProgress {
  loaded: number;
  total: number;
}

export interface DownloadOptions {
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
}

type NodeRequire = (name: string) => unknown;

interface NodeHttpResponse {
  statusCode?: number;
  headers: Record<string, string | string[] | undefined>;
  on(event: string, handler: (...args: unknown[]) => void): void;
  pipe(target: unknown): void;
  resume(): void;
}

interface NodeHttpRequest {
  on(event: string, handler: (...args: unknown[]) => void): void;
  setTimeout(ms: number, handler: () => void): void;
  destroy(error?: Error): void;
}

interface NodeHttpModule {
  get(
    url: string,
    options: { headers: Record<string, string> },
    handler: (response: NodeHttpResponse) => void,
  ): NodeHttpRequest;
}

/** 依次尝试镜像地址；成功返回实际使用的 URL */
export async function downloadFromMirrors(
  urls: string[],
  dest: string,
  options: DownloadOptions = {},
): Promise<string> {
  const require = getNodeRequire();
  if (!require) throw new Error("仅桌面端支持下载运行时");

  const fs = require("fs") as {
    unlinkSync(path: string): void;
  };

  let lastError: Error | null = null;
  for (const url of urls) {
    try {
      await downloadOne(require, url, dest, options);
      return url;
    } catch (error) {
      lastError = toError(error);
      // 用户取消不是镜像故障，立即停止，不要继续空转后续源
      if (options.signal?.aborted) throw lastError;
      try {
        fs.unlinkSync(dest);
      } catch {
        /* 文件可能尚未创建 */
      }
    }
  }
  throw lastError ?? new Error("没有可用的下载地址");
}

function downloadOne(
  require: NodeRequire,
  url: string,
  dest: string,
  options: DownloadOptions,
  redirects = 0,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error("已取消下载"));
      return;
    }

    // 所有失败路径共用 settle：移除 abort 监听，避免取消/超时后监听残留
    let settled = false;
    let cleanupAbort: (() => void) | undefined;
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanupAbort?.();
      reject(error);
    };

    const client = (url.startsWith("https:") ? require("https") : require("http")) as NodeHttpModule;
    const fs = require("fs") as {
      createWriteStream(path: string): {
        on(event: string, handler: (...args: unknown[]) => void): void;
        destroy(): void;
        close(callback: () => void): void;
      };
      unlinkSync(path: string): void;
    };

    const request = client.get(
      url,
      { headers: { "User-Agent": "Obsidian-ObPlugin" } },
      (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers["location"];

        if (status >= 300 && status < 400 && typeof location === "string") {
          response.resume();
          if (redirects >= 5) {
            reject(new Error("重定向次数过多"));
            return;
          }
          const next = new URL(location, url).toString();
          resolve(downloadOne(require, next, dest, options, redirects + 1));
          return;
        }

        if (status !== 200) {
          response.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }

        const header = response.headers["content-length"];
        const total = Number(Array.isArray(header) ? header[0] : header) || 0;
        let loaded = 0;
        const output = fs.createWriteStream(dest);

        const onAbort = (): void => {
          request.destroy();
          output.destroy();
          try {
            fs.unlinkSync(dest);
          } catch {
            /* 忽略清理失败 */
          }
          fail(new Error("已取消下载"));
        };
        cleanupAbort = () => options.signal?.removeEventListener("abort", onAbort);
        options.signal?.addEventListener("abort", onAbort, { once: true });

        response.on("data", (...args) => {
          const chunk = args[0] as { length: number };
          loaded += chunk.length;
          options.onProgress?.({ loaded, total });
        });
        response.on("error", (...args) => fail(args[0] as Error));
        output.on("error", (...args) => fail(args[0] as Error));
        output.on("finish", () => {
          if (settled) return;
          settled = true;
          cleanupAbort?.();
          output.close(() => resolve());
        });

        response.pipe(output);
      },
    );

    request.on("error", (...args) => fail(args[0] as Error));
    request.setTimeout(60_000, () => {
      request.destroy(new Error("下载超时"));
      fail(new Error("下载超时"));
    });
  });
}
