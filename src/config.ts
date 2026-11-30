/**
 * 全局常量（版本检查与自更新共用）。
 * 仓库地址、Release 附件清单只在这里定义一次，避免多处硬编码漂移。
 */
export const GITHUB_REPO = "2628716354/ObPlugin";
export const GITEE_REPO = "goodzs/ObPlugin";

/** 一次插件安装/更新需要的全部文件；顺序即下载与写入顺序 */
export const RELEASE_ASSETS = ["main.js", "manifest.json", "styles.css"] as const;
export type ReleaseAsset = (typeof RELEASE_ASSETS)[number];

export const RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
export const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases`;
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO}`;
export const GITEE_REPO_URL = `https://gitee.com/${GITEE_REPO}`;
