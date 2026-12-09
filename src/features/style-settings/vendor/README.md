# vendor：obsidian-style-settings（上游源码）

用途：完整复刻社区插件 **Style Settings** 的能力（解析 CSS 里的 `@settings` 注释块，
把主题 / 片段暴露的 CSS 变量与 body class 渲染成可操作面板）。

## 来源

- 仓库：https://github.com/community-archive/obsidian-style-settings
- 提交：`8ecefa956cf663ed11cb015769b3959df6419c40`（2026-07-13）
- 版本：`1.0.9`
- 许可证：**GPL-3.0**（全文见同目录 `LICENSE.md`）

除下面列出的接缝改动，`src/` 下的文件与上述提交逐字节一致；上游自带的 4 个测试套件
（`SettingsManager` / `SettingsValidation` / `Utils` / `numericUtils`，共 59 例）
已搬进本仓库 `tests/vendor/` 持续运行。

## 许可提示

本仓库其余代码为 MIT，但本目录下的代码是 GPL-3.0 的衍生作品。
若对外分发包含本目录的构建产物，整个插件应按 GPL-3.0 分发（GPL 的传染性）。
若需保持 MIT，只能使用不包含本目录的实现。

## 相对上游的改动（仅移植必需的接缝）

1. `src/main.ts` → `vendor/main.ts`：上游的插件本体（`extends Plugin`）被改成**纯类型契约**，
   真正的宿主实现在 `../runtime.ts`（生命周期、命令、视图由 FeatureModule 接管）。
2. 所有 `import CSSSettingsPlugin from './main'` 改为 `import type ...`，
   避免 esbuild 为纯类型模块生成运行时导入。
3. `src/...` 绝对导入改为相对路径（上游用 `baseUrl: "."`，本仓库不做该配置）。
4. `settingsView/CSSSettingsTab.ts` 删除：ObPlugin 的功能不能自己注册 `PluginSettingTab`
   （无对应反注册 API），面板改由 `../ui/style-settings-modal.ts`（弹窗）承载。
5. `settingsView/SettingsView.ts` 的 `viewType` 改为 `obplugin-style-settings`，
   避免与独立安装的同名插件（`style-settings`）抢同一个视图类型。
6. 属性声明补 `!` definite-assignment 断言：本仓库开启 `strict`，
   上游只开了 `strictNullChecks`，否则 `strictPropertyInitialization` 报错。
   纯编译期语法糖，运行行为不变。
7. CSS 从 `main.ts` 的 `import './css/*.css'` 移到插件根 `styles.css`
   （Obsidian 只自动加载插件目录下的 `styles.css`）。
8. 去掉 Settings Search 插件的兼容注册（上游 `registerSettingsToSettingsSearch()`）：
   它把条目挂到「Style Settings 设置页」这个 tab 上，而本插件没有原生设置页，
   注册过去会变成点不开的搜索结果。
9. `Utils.ts` 的 `ErrorList` 增加可选 `severity`，`SettingsMarkup.displayErrors`
   据此把「已自动修正」的校验告警折叠成一行（详见顶部项目说明）；解析失败仍走红框。
10. 上游的 `main.ts`（插件本体）不在 vendor 内实现，其行为由 `../runtime.ts` 复刻，
    `vendor/main.ts` 只剩类型契约。

除上述接缝外，解析、校验、CSS 变量下发、class 切换、导入导出、i18n 均保持上游实现不变。
