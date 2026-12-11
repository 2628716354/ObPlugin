/** 「仓库快速切换」功能在设置面板中的卡片 */
export function vaultSwitchCard(): string {
  return `
  <div class="obplugin-card">
    <div class="obplugin-card-header">
      <div class="obplugin-card-head">
        <span class="obplugin-card-title">仓库快速切换</span>
      </div>
      <div class="obplugin-card-desc">点击仓库即可在当前窗口位置切换，不重新加载，原仓库窗口保留</div>
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">运行状态</span>
      </div>
      <span class="obplugin-row-value" x-text="vaultSwitchStatus"></span>
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">手动切换</span>
        <span class="obplugin-help" data-tip="也可以直接点击左下角的仓库名，在菜单里选择目标仓库&#10;按住 Ctrl / Cmd 点击仍按 Obsidian 原生方式在新窗口打开">?</span>
      </div>
      <button class="obplugin-btn" type="button" x-on:click="openVaultSwitchPicker">选择仓库…</button>
    </div>

    <div class="obplugin-hint">
      仅桌面端可用。需在参与切换的每个仓库中都启用本插件，才能来回切换；未启用插件的仓库会走 Obsidian 原生行为。<br />
      关掉任一仓库窗口时会连带关闭其它后台的仓库窗口（避免 Obsidian 进程残留）。切换异常可运行命令「仓库切换：复制诊断信息」。
    </div>
  </div>`;
}
