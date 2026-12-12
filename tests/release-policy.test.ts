import { describe, expect, it } from "vitest";
import { bumpVersion, decideBump } from "../scripts/version-policy.mjs";

describe("版本号策略", () => {
  it("feat 提交升 minor", () => {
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

  it("`!:` 与 BREAKING CHANGE 升 major，且优先于 feat", () => {
    expect(decideBump([{ subject: "feat!: 重命名命令 id" }]).kind).toBe("major");
    expect(
      decideBump([{ subject: "feat: 新功能", body: "BREAKING CHANGE: 配置结构不兼容" }]).kind,
    ).toBe("major");
  });

  it("没有提交时按 patch，不会误升 minor", () => {
    expect(decideBump([]).kind).toBe("patch");
  });

  it("SemVer 进位规则", () => {
    expect(bumpVersion("1.53.11", "patch")).toBe("1.53.12");
    expect(bumpVersion("1.53.11", "minor")).toBe("1.54.0");
    expect(bumpVersion("1.53.11", "major")).toBe("2.0.0");
  });
});
