/**
 * 版本号策略：把「升 patch 还是 minor」从临场判断变成可复现的规则。
 *
 * 规则（依据自上个 tag 以来的提交）：
 *   - 有 `!:` 或 `BREAKING CHANGE` → major（配置结构不兼容、命令 id 改名等）
 *   - 有 `feat:` / `feat(scope):` → minor（用户可见的新功能）
 *   - 其余（fix / chore / docs / refactor / test / perf / style）→ patch
 *
 * 纯函数，不读文件、不碰 git，便于单测；`scripts/release.mjs` 只负责取提交再调用它。
 */

const FEATURE = /^feat(?:\([^)]*\))?!?:/;
const BREAKING_SUBJECT = /^[a-zA-Z]+(?:\([^)]*\))?!:/;
const BREAKING_BODY = /\bBREAKING[ -]CHANGE\b/;

/**
 * 按提交类型决定该升哪一位。
 * @param {{ subject: string, body?: string }[]} commits 自上个 tag 以来的提交
 * @returns {{ kind: "major" | "minor" | "patch", reason: string }}
 */
export function decideBump(commits) {
  const breaking = commits.find(
    (commit) => BREAKING_SUBJECT.test(commit.subject) || BREAKING_BODY.test(commit.body ?? ""),
  );
  if (breaking) {
    return { kind: "major", reason: `检测到不兼容变更：${breaking.subject}` };
  }

  const feature = commits.find((commit) => FEATURE.test(commit.subject));
  if (feature) {
    return { kind: "minor", reason: `检测到新功能：${feature.subject}` };
  }

  return {
    kind: "patch",
    reason: commits.length === 0 ? "自上个版本以来没有新提交" : "没有 feat / BREAKING 提交",
  };
}

/**
 * SemVer 进位；major 会把后两位清零，minor 会清零 patch。
 * @param {string} current
 * @param {"major" | "minor" | "patch"} kind
 * @returns {string}
 */
export function bumpVersion(current, kind) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
  if (!match) throw new Error(`当前版本号不合法：${current}`);
  const [major, minor, patch] = match.slice(1).map(Number);
  if (kind === "major") return `${major + 1}.0.0`;
  if (kind === "minor") return `${major}.${minor + 1}.0`;
  if (kind === "patch") return `${major}.${minor}.${patch + 1}`;
  throw new Error(`未知的版本位：${kind}`);
}
