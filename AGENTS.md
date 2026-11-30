# AGENTS.md — ObPlugin 交接说明

给接手这个仓库的 AI/开发者看：怎么改、怎么验证、怎么发版。**改完代码必须按第 2 节发版**，否则用户端 BRAT / 面板更新拿不到新版本。

## 1. 项目概况

- Obsidian 插件，`manifest.json` 的 `id = obplugin`，显示名 `name = ★ ObPlugin`
- 双仓库：Gitee `goodzs/ObPlugin`（origin，主仓库）、GitHub `2628716354/ObPlugin`（github，供 BRAT 安装）
- 现有功能：导出当前笔记为 **DOCX**（图片内嵌）、**PDF**（Chromium 打印 + 原生书签大纲）、设置面板内检查更新与一键自更新
- 运行环境参考：Obsidian 1.15.1 / Electron 43.8.9 / Chromium 150；PDF 书签依赖 `generateDocumentOutline`（Chromium 126+）

## 2. 开发与发版流程（核心）

```powershell
npm run build                              # tsc 类型检查 + esbuild 打包，产出 main.js / styles.css
npm run dev                                # 开发监听模式（不产出发布物）
npm run deploy -- --vault "<库路径>"        # 本地安装到指定 Vault 用于调试
npm run release -- --bump patch            # 发版：bug 修复
npm run release -- --bump minor            # 发版：新功能
npm run release -- --bump major            # 发版：不兼容变更
npm run release -- --no-bump               # 重发当前版本（补传附件）
```

`npm run release` 内部依次完成（脚本见 `scripts/release.mjs`）：

1. 检查工作区必须干净（有未提交改动会拒绝执行）
2. 构建
3. 升版本号：`package.json` + `manifest.json` + `versions.json`
4. `git commit` 版本提交
5. 打 tag `vX.Y.Z`
6. 推 Gitee（origin）→ 推 GitHub（github，经代理 + token）
7. 创建 GitHub Release，上传 `main.js`、`manifest.json`、`styles.css` 三个附件

**发版后不要手工再改版本号，也不要单独 `git push` tag**，版本一致性由脚本保证。

### 凭证与网络

- GitHub 推送 token：放仓库根目录 `.gh-token`（已 gitignore）或环境变量 `GITHUB_TOKEN`
- `github.com` 直连被重置，需代理 `127.0.0.1:7897`；仓库级别已配置：
  `git config http.https://github.com.proxy http://127.0.0.1:7897`
- `api.github.com`、`cdn.jsdelivr.net`、`gitee.com` 可直连

## 3. 硬性约束

- **不要改 `manifest.id`**（现在是 `obplugin`）：改了等于新插件，用户需重装、原设置失效
- `id` 只能小写字母、数字、`-`
- `main.js` / `styles.css` 必须进 git（Release 附件与仓库根文件都依赖它们）
- 设置面板使用 **@alpinejs/csp**：表达式中不支持任意 JS 语句，复杂逻辑写成组件方法，模板里只调方法/做比较
- 不要引入 Tailwind 或会重置 Obsidian 全局样式的 CSS；样式一律用 Obsidian 主题变量
- 版本检查**不要**把 GitHub/Gitee API 当主源（匿名接口按 IP 限流，会 403）。当前顺序：jsDelivr → Gitee raw（`?t=` 破 CDN 缓存）→ Gitee API → GitHub API

## 4. 代码地图

| 路径 | 职责 |
|---|---|
| `src/main.ts` | 插件入口、命令注册、DOCX/PDF 导出流水线 |
| `src/docx/builder.ts` | mdast → docx（标题写入 `outlineLevel`，Word 导航窗格依赖此项） |
| `src/markdown/parse.ts` | markdown → mdast，含 wiki 图片语法预处理 |
| `src/images/` | 图片解析、格式与尺寸 |
| `src/pdf/render.ts` | mdast → 打印用 HTML（图片转 data URI） |
| `src/pdf/export.ts` | 隐藏 BrowserWindow + `printToPDF` 生成 PDF |
| `src/save.ts` | 保存：Vault 相对路径 / 本地绝对路径 / 系统另存为；同名覆盖或加序号 |
| `src/settings.ts` | 设置面板（Alpine）、版本检查源、设置结构 |
| `src/updater.ts` | 下载新版本文件 + 插件级热重载（禁用到重新启用，不动整个 Obsidian） |
| `scripts/release.mjs` | 发版全流程 |
| `scripts/deploy.mjs` | 本地部署到 Vault |

## 5. 验证方式

- 无自动化测试；改完必须 `npm run build` 通过，再在 Obsidian 里实际导出 DOCX/PDF 验证
- 如需本地验证产物，可写临时脚本用 esbuild 打包后 node 运行，用完删除，不要留在仓库
