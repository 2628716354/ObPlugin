# 发版与网络：踩坑记录

> 由 `AGENTS.md` 第 2 节拆出（2026-12-11），保留原始表述。
> 维护规则：改发版脚本 / 网络回退逻辑的同一提交必须同步更新本文和 AGENTS.md 摘要。

- **检查更新依赖仓库公开**：四个版本源与自更新下载全部是匿名请求（jsDelivr、Gitee raw、GitHub contents/Releases），仓库改私有后会统一 404，不会静默降级。若必须私有源码，另建公开分发仓库（只放 `main.js` / `manifest.json` / `styles.css`）并把 `src/core/config.ts` 指向它；不要在 `main.js` 里硬编码 token（可被解包提取），也不要把「私有仓库 + jsDelivr」当可用组合。
- **发版前工作区必须干净**：`scripts/release.mjs` 预检会拒绝脏工作区，所以改完代码先 `git add && git commit`，再 `npm run release -- --bump patch`。
- **发版后如有后续提交，必须手动推两个远端**：发版脚本只在发那一刻推送。`v1.40.37` 之后做的文档提交留在本地，用户在 Gitee 上找不到新文件；补推命令 `git push origin main && git push github main`。
- **纯文档 / 注释提交可以不发版，但仍要推双远端**：只动 `docs/`、`AGENTS.md`、`.md` 经验记录（不碰 `main.js` / `styles.css` / `manifest.json`）时不必跑 `npm run release`，否则会白升一个版本号；但必须手动 `git push origin main && git push github main`，否则另一台机器和用户端都看不到这些文档。改了任何会被打包进 `main.js` 或随 Release 分发的文件（含 `styles.css`）就必须发版。
- **发版后不要执行本地 `npm run deploy`**：发版链路到「远端 Release 附件 + jsDelivr 刷新」为止，用户在插件设置里点「检查更新」拉取。`npm run deploy` 只是本地调试手段，发版后执行是多余的、还会绕开真实更新链路；只有用户明确要求本地调试时才用。`--skip-build` 仅用于刚构建完直接复制、避免重复构建。
- **CI 查询**：本机 `gh` 不可用，用 `.gh-token` + `curl https://api.github.com/repos/2628716354/ObPlugin/actions/runs?per_page=1` 读 `status/conclusion`，轮询到非空即可（详见 `docs/tooling-notes.md`）。
- `github.com` 直连被重置，需代理 `127.0.0.1:7897`（仓库级已配 `git config http.https://github.com.proxy`）；`api.github.com` / `cdn.jsdelivr.net` / `gitee.com` 可直连，但 **`uploads.github.com`（Release 附件上传）时通时不通**。发版脚本 `scripts/release.mjs` 顶部统一 `delete process.env.HTTPS_PROXY/…`——**WorkBuddy / CodeBuddy 会话注入的 `HTTPS_PROXY=http://127.0.0.1:58344` 是不通的服务代理，Node fetch 读它会让 GitHub API 全部 `ConnectTimeoutError`**——API 先直连（15s 超时）、网络失败再经 `githubApiViaProxy()` 回退到 git config 代理（HTTP 4xx/5xx 不回退，保留状态码给 422 复用 Release 之类的分支）；`uploadAsset()` 直连优先、`uploadAssetViaProxy()` 回退到 git config 代理（`curl --config -` + stdin 传 token，不进进程列表）。因为 7897 代理也可能对 api 返回 403、uploads 直连又时通时断，写死任何一条都会偶发卡在「创建 Release 并同步附件」，两条通道都要保留；普通终端同样适用，不必手动 `env -u`。`syncAssets()` 第 4 步重命名附件后**必须回读附件列表确认**再决定是否补传——重命名请求可能已生效但响应超时（`fetch failed`），盲目补传会撞 422 `already_exists`（v1.40.11 踩过）。**重命名成功后绝不能再按同一个 asset id 删除「暂存附件」**：id 已经属于正式附件，旧实现会把刚改好名的 `main.js` 删掉，日志还显示「发布成功」但 Release 里没有 main.js（v1.40.16 踩过，已加 `keepAsset` 守卫）。`syncAssets()` 末尾还会回读全部正式名并校验 size>0，缺任何一个直接失败；发完版可用 `--no-bump` 续跑补附件
