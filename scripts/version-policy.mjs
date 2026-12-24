/**
 * 版本号策略：把「升 patch 还是 minor」从临场判断变成可复现、带硬护栏的规则。
 *
 * 规则（依据自上个 tag 以来的提交 + 最近发布历史）：
 *   1. 有 `!:` 或 `BREAKING CHANGE` → major（配置结构不兼容、命令 id 改名等）
 *   2. 有 `feat:` / `feat(scope):` → 默认 minor，但受两道强制冷却约束：
 *      - 全局节流：最近 MINOR_COOLDOWN_RELEASES 次发布里有 minor → 自动判定只给 patch；
 *      - 同 scope 冷却：同一 scope 在最近 SCOPE_COOLDOWN_MINORS 次 minor 里升过 → 只给 patch。
 *      确需突破时显式 `npm run release -- --bump minor`（自动判定无权连升）。
 *   3. 其余（fix / chore / docs / refactor / test / perf / style）→ patch
 *
 * 背景：同一功能连续迭代时，很容易把交互调整 / 样式调整 / 内部重构标成 `feat:`，
 * 导致 minor 一路猛涨；这里用发布历史兜底，不依赖每次都标对 commit type。
 *
 * 纯函数，不读文件、不碰 git，便于单测；`scripts/release.mjs` 只负责取提交与历史再调用它。
 */

const FEATURE = /^feat(?:\(([^)]*)\))?!?:/;
const FEATURE_SCOPE = /^feat(?:\(([^)]*)\))?!?:/;
const BREAKING_SUBJECT = /^[a-zA-Z]+(?:\([^)]*\))?!:/;
const BREAKING_BODY = /\bBREAKING[ -]CHANGE\b/;

/** 最近 N 次发布里有 minor，就不再自动升 minor（至少隔 N 次发布） */
export const MINOR_COOLDOWN_RELEASES = 3;
/** 同一 scope 在最近 N 次 minor 发布里出现过，就不再自动给该 scope 升 minor */
export const SCOPE_COOLDOWN_MINORS = 3;

/** 从 `feat(scope): ...` 里取 scope；无作用域返回空串 */
export function parseFeatureScope(subject) {
  const match = FEATURE_SCOPE.exec(subject ?? "");
  return (match?.[1] ?? "").trim();
}

/**
 * 按提交类型与最近发布历史决定该升哪一位。
 * @param {{ subject: string, body?: string }[]} commits 自上个 tag 以来的提交
 * @param {{ recentReleaseKinds?: string[], recentMinorScopes?: string[] }} history
 *        最近发布历史（按时间倒序，越靠前越新）
 * @returns {{ kind: "major" | "minor" | "patch", reason: string, blockedFrom?: "minor" }}
 */
export function decideBump(commits, history = {}) {
  const recentReleaseKinds = history.recentReleaseKinds ?? [];
  const recentMinorScopes = history.recentMinorScopes ?? [];

  const breaking = commits.find(
    (commit) => BREAKING_SUBJECT.test(commit.subject) || BREAKING_BODY.test(commit.body ?? ""),
  );
  if (breaking) {
    return { kind: "major", reason: `检测到不兼容变更：${breaking.subject}` };
  }

  const feature = commits.find((commit) => FEATURE.test(commit.subject));
  if (feature) {
    const scope = parseFeatureScope(feature.subject);
    const coolingScopes = recentMinorScopes.slice(0, SCOPE_COOLDOWN_MINORS);
    if (scope && coolingScopes.includes(scope)) {
      return {
        kind: "patch",
        blockedFrom: "minor",
        reason: `同一功能「${scope}」在最近 ${SCOPE_COOLDOWN_MINORS} 次 minor 中已升过，自动降级为 patch：${feature.subject}（确需 minor 请显式 --bump minor）`,
      };
    }
    const recentKinds = recentReleaseKinds.slice(0, MINOR_COOLDOWN_RELEASES);
    if (recentKinds.includes("minor")) {
      return {
        kind: "patch",
        blockedFrom: "minor",
        reason: `最近 ${MINOR_COOLDOWN_RELEASES} 次发布已有 minor，自动降级为 patch：${feature.subject}（确需 minor 请显式 --bump minor）`,
      };
    }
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
