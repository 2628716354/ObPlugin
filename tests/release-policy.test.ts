import { describe, expect, it } from "vitest";
import {
  MINOR_COOLDOWN_RELEASES,
  SCOPE_COOLDOWN_MINORS,
  bumpVersion,
  decideBump,
  parseFeatureScope,
} from "../scripts/version-policy.mjs";

describe("版本号策略", () => {
  it("feat 提交在无冷却历史时升 minor", () => {
    const decision = decideBump([{ subject: "fix: 修个 bug" }, { subject: "feat(wiki): 新面板" }]);
    expect(decision.kind).toBe("minor");
    expect(decision.reason).toContain("feat(wiki)");
  });

  it("fix / chore / docs 只升 patch", () => {
    const decision = decideBump([
      { subject: "fix(any-to-md): 修复超时" },
      { subject: "chore: 升级依赖" },
      { subject: "docs: 更新说明" },
    ]);
    expect(decision.kind).toBe("patch");
  });

  it("`!:` 与 BREAKING CHANGE 判定为不兼容变更（major），不受 minor 冷却限制，进位到 0.(y+1).0", () => {
    const hot = { recentReleaseKinds: ["minor", "patch"], recentMinorScopes: ["wiki"] };
    expect(decideBump([{ subject: "feat!: 重命名命令 id" }], hot).kind).toBe("major");
    expect(
      decideBump(
        [{ subject: "feat: 新功能", body: "BREAKING CHANGE: 配置结构不兼容" }],
        hot,
      ).kind,
    ).toBe("major");
    expect(bumpVersion("0.79.22", "major")).toBe("0.80.0");
  });

  it(`最近 ${MINOR_COOLDOWN_RELEASES} 次发布已有 minor 时，自动判定强制降为 patch`, () => {
    const decision = decideBump([{ subject: "feat: 新独立功能" }], {
      recentReleaseKinds: ["patch", "minor", "patch", "patch"],
      recentMinorScopes: ["wiki"],
    });
    expect(decision.kind).toBe("patch");
    expect(decision.blockedFrom).toBe("minor");
    expect(decision.reason).toContain("自动降级为 patch");
    expect(decision.reason).toContain("--bump minor");
  });

  it(`同一 scope 在最近 ${SCOPE_COOLDOWN_MINORS} 次 minor 已升过时，即使全局窗口外也强制 patch`, () => {
    const decision = decideBump([{ subject: "feat(gp-review): 又加了一个入口" }], {
      recentReleaseKinds: ["patch", "patch", "patch", "patch"],
      recentMinorScopes: ["gp-review", "wiki", "wiki"],
    });
    expect(decision.kind).toBe("patch");
    expect(decision.blockedFrom).toBe("minor");
    expect(decision.reason).toContain("gp-review");
  });

  it("冷却窗口之外、不同 scope 的 feat 仍可自动升 minor", () => {
    const decision = decideBump([{ subject: "feat(pdf): 新书签能力" }], {
      recentReleaseKinds: ["patch", "patch", "patch"],
      recentMinorScopes: ["gp-review", "gp-review", "gp-review"],
    });
    expect(decision.kind).toBe("minor");
  });

  it("没有提交时按 patch，不会误升 minor", () => {
    expect(decideBump([]).kind).toBe("patch");
  });

  it("解析 feat scope", () => {
    expect(parseFeatureScope("feat(gp-review): 支持 ID 列")).toBe("gp-review");
    expect(parseFeatureScope("feat!: 破坏性变更")).toBe("");
    expect(parseFeatureScope("fix: 修 bug")).toBe("");
  });

  it("版本号第一位锁定为 0，只递增后两位（SemVer 0.x 阶段）", () => {
    expect(bumpVersion("0.79.22", "patch")).toBe("0.79.23");
    expect(bumpVersion("0.79.22", "minor")).toBe("0.80.0");
    // 不兼容变更（major）按 minor 进位，绝不产出 1.0.0 / 2.0.0
    expect(bumpVersion("0.79.22", "major")).toBe("0.80.0");
    expect(bumpVersion("0.0.9", "patch")).toBe("0.0.10");
    expect(bumpVersion("0.9.9", "minor")).toBe("0.10.0");
    // 历史 1.x 首次过渡到 0.x（自 v0.79.23 起）
    expect(bumpVersion("1.79.22", "patch")).toBe("0.79.23");
    expect(bumpVersion("1.79.22", "minor")).toBe("0.80.0");
    expect(bumpVersion("1.79.22", "major")).toBe("0.80.0");
    expect(() => bumpVersion("v1.2.3", "patch")).toThrow(/不合法/);
  });
});
