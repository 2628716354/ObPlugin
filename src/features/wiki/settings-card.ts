/**
 * 「Wiki 维护」设置卡片（主界面极简）。
 *
 * 只展示服务商 + API Key；协议、地址、模型、采样参数、策略与 ACP
 * 全部收进「高级设置」二级弹窗。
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
      <select class="dropdown" x-model="llmPreset" x-on:change="choosePreset($event.target.value)">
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
  </div>`;
}
