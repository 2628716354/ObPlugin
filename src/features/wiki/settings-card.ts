/** 「Wiki 维护」功能在设置面板中的卡片（含 LLM 对话 / ACP 配置） */
export function wikiSettingsCard(): string {
  return `
  <div class="obplugin-card">
    <div class="obplugin-card-header">
      <div class="obplugin-card-head">
        <span class="obplugin-card-title">LLM 对话</span>
      </div>
      <div class="obplugin-card-desc">侧边栏对话面板：API 直连或 ACP 代理（桌面端），支持会话管理、笔记上下文与 Wiki 斜杠命令（/init、/ingest、/query、/lint）。</div>
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">后端模式</span>
        <span class="obplugin-help" data-tip="API 直连：使用下方协议与 Key&#10;ACP：启动本地代理进程，可读写 Vault 文件、执行终端命令（仅桌面端）">?</span>
      </div>
      <select class="dropdown" x-model="llmMode" x-on:change="persistMode">
        <option value="api">API 直连</option>
        <option value="acp">ACP 代理（桌面端）</option>
      </select>
    </div>

    <div x-show="llmMode === 'api'">

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">接口协议</span>
        <span class="obplugin-help" data-tip="OpenAI 兼容：/v1/chat/completions，适用于 OpenAI 与多数兼容网关&#10;Anthropic：/v1/messages">?</span>
      </div>
      <div class="obplugin-dropdown" x-bind:data-open="llmProviderOpen" x-on:click.outside="closeLlmProviderMenu">
        <button class="obplugin-dropdown-btn" type="button" x-on:click="toggleLlmProviderMenu">
          <span x-show="llmProvider === 'openai'">OpenAI 兼容</span>
          <span x-show="llmProvider !== 'openai'">Anthropic</span>
          <span class="obplugin-caret"></span>
        </button>
        <div class="obplugin-dropdown-menu" x-show="llmProviderOpen">
          <button
            type="button"
            class="obplugin-dropdown-item"
            x-bind:data-active="llmProvider === 'openai'"
            x-on:click="chooseLlmProvider('openai')"
          >OpenAI 兼容</button>
          <button
            type="button"
            class="obplugin-dropdown-item"
            x-bind:data-active="llmProvider === 'anthropic'"
            x-on:click="chooseLlmProvider('anthropic')"
          >Anthropic</button>
        </div>
      </div>
    </div>

    <div class="obplugin-field">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">Base URL</span>
        <span class="obplugin-help" data-tip="OpenAI 兼容默认 https://api.openai.com/v1&#10;Anthropic 默认 https://api.anthropic.com&#10;自建网关填到 /v1 层级即可">?</span>
      </div>
      <input
        class="obplugin-input"
        type="text"
        placeholder="https://api.openai.com/v1"
        x-model="llmBaseUrl"
        x-on:change="persistLlm"
      />
    </div>

    <div class="obplugin-field">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">API Key</span>
        <span class="obplugin-help" data-tip="仅保存在本机 data.json，不会上传到任何第三方服务">?</span>
      </div>
      <input
        class="obplugin-input"
        type="password"
        placeholder="sk-..."
        x-model="llmApiKey"
        x-on:change="persistLlm"
      />
    </div>

    <div class="obplugin-field">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">模型</span>
      </div>
      <input
        class="obplugin-input"
        type="text"
        placeholder="gpt-4o-mini / claude-sonnet-4-5"
        x-model="llmModel"
        x-on:change="persistLlm"
      />
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">温度</span>
        <span class="obplugin-help" data-tip="0 更确定，2 更发散；常用 0.7">?</span>
      </div>
      <input
        class="obplugin-input obplugin-input--short"
        type="number"
        min="0"
        max="2"
        step="0.1"
        x-model="llmTemperature"
        x-on:change="persistLlm"
      />
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">最大回复 token</span>
      </div>
      <input
        class="obplugin-input obplugin-input--short"
        type="number"
        min="1"
        step="1"
        x-model="llmMaxTokens"
        x-on:change="persistLlm"
      />
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">上下文预算</span>
        <span class="obplugin-help" data-tip="发送给模型的历史消息 token 上限，超出后从最旧的消息开始丢弃">?</span>
      </div>
      <input
        class="obplugin-input obplugin-input--short"
        type="number"
        min="1000"
        step="1000"
        x-model="llmContextBudget"
        x-on:change="persistLlm"
      />
    </div>

    <div class="obplugin-field">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">系统提示词</span>
        <span class="obplugin-help" data-tip="每次对话都会作为 system 消息发送，可用来固定回答风格">?</span>
      </div>
      <textarea
        class="obplugin-input obplugin-textarea"
        rows="3"
        x-model="llmSystemPrompt"
        x-on:change="persistLlm"
      ></textarea>
    </div>
    </div>

    <div x-show="llmMode === 'acp'">
      <div class="obplugin-field">
        <div class="obplugin-card-head">
          <span class="obplugin-row-title">启动命令</span>
          <span class="obplugin-help" data-tip="ACP 代理可执行文件，例如 npx、claude-code-acp&#10;仅桌面端可用；命令与参数之间按空格拆分">?</span>
        </div>
        <input
          class="obplugin-input"
          type="text"
          placeholder="例如：npx"
          x-model="acpCommand"
          x-on:change="persistAcp"
        />
      </div>

      <div class="obplugin-field">
        <div class="obplugin-card-head">
          <span class="obplugin-row-title">启动参数</span>
          <span class="obplugin-help" data-tip="支持双引号 / 单引号包裹带空格的参数">?</span>
        </div>
        <input
          class="obplugin-input"
          type="text"
          placeholder="例如：-y @zed-industries/claude-code-acp"
          x-model="acpArgs"
          x-on:change="persistAcp"
        />
      </div>

      <div class="obplugin-field">
        <div class="obplugin-card-head">
          <span class="obplugin-row-title">环境变量</span>
          <span class="obplugin-help" data-tip="每行一条 KEY=VALUE；可填写模型网关地址或鉴权信息">?</span>
        </div>
        <textarea
          class="obplugin-input obplugin-textarea"
          rows="3"
          placeholder="ANTHROPIC_API_KEY=sk-..."
          x-model="acpEnv"
          x-on:change="persistAcp"
        ></textarea>
      </div>

      <div class="obplugin-field obplugin-field--row">
        <div class="obplugin-card-head">
          <span class="obplugin-row-title">请求超时（毫秒）</span>
        </div>
        <input
          class="obplugin-input obplugin-input--short"
          type="number"
          min="1000"
          step="1000"
          x-model="acpTimeout"
          x-on:change="persistAcp"
        />
      </div>
    </div>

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
  </div>`;
}
