/**
 * 版本检查网络层：并发查询所有源，取其中最大的版本号。
 * 与设置面板 UI 分离，便于单独维护各源与超时策略。
 */
import { requestUrl } from "obsidian";
import { GITEE_REPO, GITHUB_REPO, RELEASE_API } from "../config";
import { errorMessage } from "../errors";

/** 加时间戳尽量绕过 CDN 缓存（实测 jsDelivr 对 @main 仍可能返回旧文件，故检查逻辑改为多源取最大值） */
function cacheBuster(): string {
  return `?t=${Date.now()}`;
}

/** 从 jsDelivr（GitHub CDN）读 manifest：无接口限流，国内可直连 */
async function fetchVersionFromJsDelivr(): Promise<string> {
  const response = await requestUrl({
    url: `https://cdn.jsdelivr.net/gh/${GITHUB_REPO}@main/manifest.json${cacheBuster()}`,
    throw: false,
  });
  if (response.status !== 200) throw new Error(`jsDelivr 返回 ${response.status}`);

  const version = (response.json as { version?: string } | undefined)?.version ?? "";
  if (!version) throw new Error("jsDelivr manifest 缺少 version 字段");
  return version.trim();
}

/** 从 Gitee raw 读 main 分支 manifest（加时间戳避免 CDN 读到旧版本） */
async function fetchVersionFromGiteeRaw(): Promise<string> {
  const response = await requestUrl({
    url: `https://gitee.com/${GITEE_REPO}/raw/main/manifest.json${cacheBuster()}`,
    throw: false,
  });
  if (response.status !== 200) throw new Error(`Gitee raw 返回 ${response.status}`);

  const version = (response.json as { version?: string } | undefined)?.version ?? "";
  if (!version) throw new Error("Gitee manifest 缺少 version 字段");
  return version.trim();
}

/** 从 Gitee API 读 main 分支 manifest 的版本号（content 为 base64） */
async function fetchVersionFromGitee(): Promise<string> {
  const response = await requestUrl({
    url: `https://gitee.com/api/v5/repos/${GITEE_REPO}/contents/manifest.json?ref=main`,
    throw: false,
  });
  if (response.status !== 200) throw new Error(`Gitee 返回 ${response.status}`);

  const payload = response.json as { encoding?: string; content?: string } | undefined;
  if (!payload?.content) throw new Error("Gitee 响应缺少 content");

  const binary = atob(payload.content.replace(/\s/g, ""));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const version = (JSON.parse(new TextDecoder().decode(bytes)) as { version?: string }).version ?? "";
  if (!version) throw new Error("Gitee manifest 缺少 version 字段");
  return version.trim();
}

/** 从 GitHub Releases 读版本号 */
async function fetchVersionFromGithub(): Promise<string> {
  const response = await requestUrl({
    url: RELEASE_API,
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "obplugin-version-check",
    },
    throw: false,
  });
  if (response.status !== 200) {
    let detail = "";
    try {
      detail = (response.json as { message?: string } | undefined)?.message ?? "";
    } catch {
      detail = "";
    }
    throw new Error(`GitHub 返回 ${response.status}${detail ? `：${detail}` : ""}`);
  }
  const tag = (response.json as { tag_name?: string } | undefined)?.tag_name ?? "";
  return tag.replace(/^v/i, "").trim();
}

/** 单个版本源最多等 8 秒，避免某个 CDN / 接口挂起拖死整次检查 */
function withTimeout<T>(task: Promise<T>, ms = 8000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("请求超时")), ms);
    task.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 读取最新版本号：并发查询所有源，取其中最大的版本号（已有 0.x 源时忽略 1.x，见迁移逻辑）。
 * 不能「第一个源成功就返回」——jsDelivr 对 @main/manifest.json 有 CDN 缓存，
 * 发版后仍会返回旧版本号（带时间戳也绕不过），会把更新检测一直卡在旧版本。
 */
export async function fetchLatestVersion(): Promise<string> {
  const errors: string[] = [];
  const sources = [
    fetchVersionFromJsDelivr,
    fetchVersionFromGiteeRaw,
    fetchVersionFromGitee,
    fetchVersionFromGithub,
  ];
  const results = await Promise.allSettled(sources.map((source) => withTimeout(source())));
  const versions: string[] = [];
  for (const result of results) {
    if (result.status === "fulfilled") {
      const version = result.value.trim();
      if (version) versions.push(version);
    } else {
      const raw = errorMessage(result.reason);
      errors.push(/rate limit/i.test(raw) ? "接口限流" : raw);
    }
  }
  if (versions.length === 0) throw new Error(errors.join("；"));
  // 1.x → 0.x 迁移：历史 1.x 的版本号在语义化比较里更大（1 > 0），
  // 但只要任一源已给出 0.x 线版本，就以 0.x 为准，避免旧 1.x 缓存把新 0.x 压住。
  const zeroLine = versions.filter((version) => /^v?0\./i.test(version.trim()));
  const pool = zeroLine.length > 0 ? zeroLine : versions;
  return pool.reduce((best, version) => (compareVersion(version, best) > 0 ? version : best));
}

/**
 * 是否为「当前 1.x、远端 0.x」的一次性迁移升级（仅插件版本检查使用）。
 * 1.x → 0.x 不能按语义化比较（0.79.24 < 1.79.23），故由桥接版专门识别。
 */
export function isZeroLineMigration(current: string, latest: string): boolean {
  const cur = (current ?? "").trim().replace(/^v/i, "");
  const next = (latest ?? "").trim().replace(/^v/i, "");
  return /^1\.\d+\.\d+/.test(cur) && /^0\.\d+\.\d+/.test(next);
}

/**
 * 语义化版本比较：a > b 返回正数。
 * 支持 `1.9.7-beta` 这类预发布后缀：主版本号相同时，正式版大于预发布版。
 */
export function compareVersion(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < Math.max(pa.numbers.length, pb.numbers.length); i++) {
    const diff = (pa.numbers[i] ?? 0) - (pb.numbers[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (pa.prerelease === pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;
  return pa.prerelease.localeCompare(pb.prerelease);
}

/** 检查更新的三种结论：未安装 / 已是最新 / 有新版本 */
export type VersionUpdateState = "missing" | "latest" | "update";

/**
 * 由「已装版本 + 最新版本」得出检查更新的结论。
 * 运行时（ACP 运行时 / AnyToMd 转换器）的「检查更新」都走这里，避免各处自己比较字符串。
 * 最新版本查不到（网络失败等）时一律按「已是最新」处理，不能凭空提示有新版。
 */
export function versionUpdateState(current: string, latest: string): VersionUpdateState {
  if (!(current ?? "").trim()) return "missing";
  if (!(latest ?? "").trim()) return "latest";
  return compareVersion(latest, current) > 0 ? "update" : "latest";
}

function parseVersion(value: string): { numbers: number[]; prerelease: string } {
  const trimmed = (value ?? "").trim().replace(/^v/i, "");
  const [core, ...rest] = trimmed.split("-");
  return {
    numbers: core.split(".").map((part) => Number.parseInt(part, 10) || 0),
    prerelease: rest.join("-").toLowerCase(),
  };
}
