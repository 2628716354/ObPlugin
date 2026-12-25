/**
 * 版本号策略：把「升 patch 还是 minor」从临场判断变成可复现、带硬护栏的规则。
 *
 * 版本号固定为 `0.y.z`：**第一位永远是 0**（历史 1.x tag 保留不复写，自 v0.79.24 起统一 0.x）。
 * 自动规则（不再依赖提交里有没有 `feat:` 来自动涨次位，防止标错类型把版本号推乱）：
 *   1. 有 `!:` 或 `BREAKING CHANGE` → 判为不兼容变更（major），但 0.x 第一位锁 0，
 *      实际进位到 minor：`0.(y+1).0`（0.x 阶段惯例）；
 *   2. 其余所有提交（fix / feat / chore / docs / refactor / test / perf / style）→ 一律 patch `0.y.(z+1)`。
 *      **`feat:` 不再自动升 minor**；`feat` 只是提示，确需为一次新功能里程碑升次位时，
 *      人工显式执行 `npm run release -- --bump minor`；
 *   3. 无论哪种判定，结果都保持 `0.y.z`。
 *
 * 一次性 `1.x → 0.x` 过渡由 `--bridge` 调用 `nextBridgeVersion(最新 v1 tag)` 生成 1.x 桥接版本，
 * 不属于日常发版规则（见 `AGENTS.md` 第 2 节）。
 *
 * 纯函数，不读文件、不碰 git，便于单测；`scripts/release.mjs` 只负责取提交再调用它。
 */

const BREAKING_SUBJECT = /^[a-zA-Z]+(?:\([^)]*\))?!:/;
const BREAKING_BODY = /\bBREAKING[ -]CHANGE\b/;
const FEATURE_SUBJECT = /^feat(?:\([^)]*\))?!?:/;

/**
 * 按提交类型决定自动升值位：只有不兼容变更升 minor，其余一律 patch。
 * @param {{ subject: string, body?: string }[]} commits 自上个 tag 以来的提交
 * @returns {{ kind: "major" | "patch", reason: string }}
 */
export function decideBump(commits) {
  const breaking = commits.find(
    (commit) => BREAKING_SUBJECT.test(commit.subject) || BREAKING_BODY.test(commit.body ?? ""),
  );
  if (breaking) {
    return {
      kind: "major",
      reason: `检测到不兼容变更：${breaking.subject}（0.x 下按 minor 进位，即 0.(y+1).0）`,
    };
  }

  const feature = commits.find((commit) => FEATURE_SUBJECT.test(commit.subject));
  if (feature) {
    return {
      kind: "patch",
      reason: `检测到 feat 但自动只升 patch：${feature.subject}（确需升 minor 请显式 --bump minor）`,
    };
  }

  return {
    kind: "patch",
    reason: commits.length === 0 ? "自上个版本以来没有新提交（仍升 patch）" : "没有不兼容变更，自动只升 patch",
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

/**
 * 一次性桥接版本：把最新历史 `1.x.y` 升一位 patch 得到 `1.x.(y+1)`，
 * 用于让仍停留在 1.x 的旧客户端先通过内置更新升到桥接版，再迁移到 0.x。
 * 仅接受 `1.x.y`，其余输入报错。
 * @param {string} legacyVersion
 * @returns {string}
 */
export function nextBridgeVersion(legacyVersion) {
  const match = /^1\.(\d+)\.(\d+)$/.exec(legacyVersion);
  if (!match) throw new Error(`桥接版本只能从 1.x.y 计算，收到：${legacyVersion}`);
  return `1.${Number(match[1])}.${Number(match[2]) + 1}`;
}
