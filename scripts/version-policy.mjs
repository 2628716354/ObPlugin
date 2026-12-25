/**
 * 版本号策略：把「升 patch 还是 minor」从临场判断变成可复现、带硬护栏的规则。
 *
 * 版本号固定为 `0.y.z`：**第一位永远是 0**（历史 1.x tag 保留不复写，自 v0.79.23 起统一 0.x）。
 * 规则（依据自上个 tag 以来的提交 + 最近发布历史）：
 *   1. 有 `!:` 或 `BREAKING CHANGE` → 判定为 major（不兼容变更），但 0.x 第一位锁 0，
 *      实际进位到 minor：`0.(y+1).0`（语义化版本 0.x 阶段惯例）；不受 minor 冷却限制
 *   2. 有 `feat:` / `feat(scope):` → 默认 minor，但受两道强制冷却约束：
 *      - 全局节流：最近 MINOR_COOLDOWN_RELEASES 次发布里有 minor → 自动判定只给 patch；
 *      - 同 scope 冷却：同一 scope 在最近 SCOPE_COOLDOWN_MINORS 次 minor 里升过 → 只给 patch。
 *      确需突破时显式 `npm run release -- --bump minor`（自动判定无权连升）。
 *   3. 其余（fix / chore / docs / refactor / test / perf / style）→ patch
 *   4. 无论哪种判定，结果都保持 `0.y.z`；旧 1.x 版本号首次进入此函数会被自动规整到 0.x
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
    return {
      kind: "major",
      reason: `检测到不兼容变更：${breaking.subject}（0.x 下按 minor 进位，即 0.(y+1).0）`,
    };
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
 * 版本号进位：第一位永远锁 0，只递增后两位（SemVer 0.x 阶段）。
 * - `patch` → `0.y.(z+1)`
 * - `minor` → `0.(y+1).0`
 * - `major`（不兼容变更）→ 按 minor 进位 `0.(y+1).0`，绝不产出 1.0.0 / 2.0.0
 * - 输入若是旧版 `1.x.y` 等非 0 开头，也会被规整为 `0.x`，完成一次性过渡
 * @param {string} current
 * @param {"major" | "minor" | "patch"} kind
 * @returns {string}
 */
export function bumpVersion(current, kind) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
  if (!match) throw new Error(`当前版本号不合法：${current}`);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (kind === "major" || kind === "minor") return `0.${minor + 1}.0`;
  if (kind === "patch") return `0.${minor}.${patch + 1}`;
  throw new Error(`未知的版本位：${kind}`);
}
