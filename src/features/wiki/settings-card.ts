/**
 * 「Wiki 维护」设置卡片（主界面）。
 *
 * - 顶部：服务商 + API Key，粘贴即用
 * - 全局设置：写文件策略 / 终端策略 / Wiki 根目录，对所有模型生效
 * - ACP：一键下载官方独立运行时，自动复用当前密钥，无需手填参数
 * 单模型的协议、地址、采样参数仍收在「高级设置」弹窗。
 */
export function wikiSettingsCard(): string {
  return `
  <div class="obplugin-card">
    <div class="obplugin-card-header">
      <div class="obplugin-card-head">
        <span class="obplugin-card-title">LLM 对话</span>
      </div>
      <div class="obplugin-card-desc">选服务商、粘贴密钥即可使用，其余参数已用推荐值。Wiki 斜杠命令：/init、/ingest、/query、/lint。</div>
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">服务商</span>
        <span class="obplugin-help" data-tip="DeepSeek：默认 deepseek-flash（V4.1 Flash），只需粘贴密钥&#10;OpenAI / Anthropic：使用各自官方接口&#10;自定义：请在「高级设置」里填写 Base URL 与模型">?</span>
      </div>
      <select class="dropdown" x-model="llmPreset" x-on:change="onPresetChange">
        <option value="deepseek">DeepSeek</option>
        <option value="openai">OpenAI</option>
        <option value="anthropic">Anthropic</option>
        <option value="custom">自定义</option>
      </select>
    </div>

    <div class="obplugin-field">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">API Key</span>
        <span class="obplugin-help" data-tip="仅保存在本机 data.json，不会上传到任何第三方服务&#10;DeepSeek Key 形如 sk-...">?</span>
      </div>
      <input
        class="obplugin-input"
        type="password"
        placeholder="粘贴 API Key，例如 sk-..."
        x-model="llmApiKey"
        x-on:change="persistLlm"
      />
    </div>

    <div class="obplugin-card-desc" x-show="llmPreset === 'custom'">
      自定义服务商：请在「高级设置」中填写 Base URL 与模型。
    </div>

    <div class="obplugin-actions">
      <button class="obplugin-btn" type="button" x-bind:disabled="llmTesting" x-on:click="testLlm">
        <span x-text="llmTesting ? '测试中…' : '保存并测试'"></span>
      </button>
      <button class="obplugin-btn obplugin-btn--secondary" type="button" x-on:click="openAdvancedSettings">
        <span>高级设置</span>
      </button>
    </div>

    <div class="obplugin-divider"></div>
    <div class="obplugin-section-title">全局设置</div>
    <div class="obplugin-card-desc">对所有模型与会话生效，只需配置一次。</div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">写文件策略</span>
        <span class="obplugin-help" data-tip="每次确认：写入前弹窗展示 diff&#10;自动允许：直接写入（仍会记录审计日志）">?</span>
      </div>
      <select class="dropdown" x-model="writePolicy" x-on:change="persistPolicies">
        <option value="prompt">每次确认</option>
        <option value="allow">自动允许</option>
      </select>
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">终端命令策略</span>
        <span class="obplugin-help" data-tip="每次确认：执行前弹窗确认命令&#10;自动允许：直接执行（仍会记录审计日志）">?</span>
      </div>
      <select class="dropdown" x-model="terminalPolicy" x-on:change="persistPolicies">
        <option value="prompt">每次确认</option>
        <option value="allow">自动允许</option>
      </select>
    </div>

    <div class="obplugin-field">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">Wiki 根目录</span>
        <span class="obplugin-help" data-tip="Wiki 页面、索引、日志与待办都放在该目录下；默认 LLM Wiki">?</span>
      </div>
      <input
        class="obplugin-input"
        type="text"
        placeholder="LLM Wiki"
        x-model="wikiRoot"
        x-on:change="persistPolicies"
      />
    </div>

    <div class="obplugin-divider"></div>
    <div class="obplugin-section-title">ACP 代理</div>
    <div class="obplugin-card-desc">自动下载官方运行时（Claude Code），并使用当前服务商的密钥；无需手动填写命令、参数或环境变量。仅桌面端可用。</div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">运行时状态</span>
      </div>
      <span class="obplugin-acp-status" x-bind:data-state="acpStatusState" x-text="acpStatusText"></span>
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">启用 ACP</span>
      </div>
      <label class="obplugin-switch">
        <input type="checkbox" x-model="acpEnabled" x-on:change="persistAcpMode" />
        <span class="obplugin-slider"></span>
      </label>
    </div>

    <div class="obplugin-actions">
      <button class="obplugin-btn" type="button" x-bind:disabled="acpInstallDisabled" x-on:click="installAcp">
        <span x-text="acpBusy ? '处理中…' : '一键安装运行时'"></span>
      </button>
      <button class="obplugin-btn obplugin-btn--secondary" type="button" x-bind:disabled="acpTestDisabled" x-on:click="testAcp">
        <span>测试 ACP</span>
      </button>
    </div>

    <div class="obplugin-card-desc" x-show="acpDetail" x-text="acpDetail"></div>
  </div>`;
}
