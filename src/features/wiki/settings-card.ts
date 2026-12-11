/**
 * 「Wiki 维护」设置卡片（主界面）。
 *
 * - 顶部：服务商 + API Key，粘贴即用
 * - 全局设置：写文件策略 / 终端策略 / Wiki 根目录，对所有模型生效
 * - ACP：一键下载官方独立运行时，自动复用当前密钥，无需手填参数
 * 单模型的协议、地址、采样参数仍收在「高级设置」弹窗。
 */
import { featureCardHeader } from "../../core/settings/feature-card";

export function wikiSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "wiki",
    title: "LLM 对话",
    desc: "选服务商、粘贴密钥即可使用，其余参数已用推荐值。内置 Wiki 斜杠命令，可在「全局设置 → 斜杠命令」中调整显示与顺序。",
  })}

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

    <div class="obplugin-field">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">Wiki 根目录</span>
        <span class="obplugin-help" data-tip="Wiki 页面、索引、日志、标签索引与待办都放在该目录下；默认 AWiki&#10;留空表示直接使用 Vault 根目录（raw / wiki / drafts / legacy 会建在库根）">?</span>
      </div>
      <input
        class="obplugin-input"
        type="text"
        placeholder="AWiki"
        x-model="wikiRoot"
        x-on:change="persistPolicies"
      />
      <div class="obplugin-card-desc">留空 = Vault 根目录；注意与库里已有的同名文件夹或笔记冲突。</div>
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">自动打标签</span>
        <span class="obplugin-help" data-tip="开启后 /ingest 会让模型为每个页面生成 2~N 个标签&#10;标签写入页面 frontmatter 的 tags 字段，小写、不带 #、支持 主题/子主题&#10;关闭后只维护 Wiki 链接，不生成标签">?</span>
      </div>
      <label class="obplugin-switch" data-tip="自动打标签">
        <input type="checkbox" x-model="tagsEnabled" x-on:change="persistTags" />
        <span class="obplugin-slider"></span>
      </label>
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">每页最多标签</span>
        <span class="obplugin-help" data-tip="范围 1~20，默认 5&#10;标签索引会写入 Wiki 根目录的 tags.md">?</span>
      </div>
      <input
        class="obplugin-input"
        style="width: 96px"
        type="number"
        min="1"
        max="20"
        x-model="tagsMax"
        x-on:change="persistTags"
      />
    </div>

    <div class="obplugin-field obplugin-field--row">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">斜杠命令</span>
        <span class="obplugin-help" data-tip="选择输入 / 时显示哪些 Wiki 命令，以及它们的排列顺序&#10;隐藏的命令仍可手动输入完整名称使用">?</span>
      </div>
      <div class="obplugin-slash-launch">
        <span class="obplugin-slash-summary" x-text="slashSummary"></span>
        <button class="obplugin-btn obplugin-btn--small obplugin-btn--secondary" type="button" x-on:click="openSlashCommandSettings">
          <span>管理</span>
        </button>
      </div>
    </div>

    <div class="obplugin-divider"></div>
    <div class="obplugin-section-head">
      <div class="obplugin-section-head-text">
        <div class="obplugin-section-title">运行时管理</div>
        <div class="obplugin-card-desc">安装后自动复用当前服务商密钥；同一时间只启用一个运行时。仅桌面端可用。</div>
      </div>
      <label class="obplugin-switch" data-tip="启用 ACP">
        <input type="checkbox" x-model="acpEnabled" x-on:change="persistAcpMode" />
        <span class="obplugin-slider"></span>
      </label>
    </div>

    <div x-show="acpEnabled">

    <div class="obplugin-runtime-row">
      <label class="obplugin-runtime-main">
        <input
          type="radio"
          name="obplugin-runtime"
          value="claude-code"
          x-model="runtimeId"
          x-on:change="persistRuntime"
        />
        <span class="obplugin-runtime-text">
          <span class="obplugin-row-title">Claude Code</span>
          <span class="obplugin-runtime-desc">ACP 适配器 · 支持权限确认、diff 与审计</span>
        </span>
      </label>
      <span
        class="obplugin-acp-status"
        x-bind:data-state="claudeInstalled ? 'installed' : 'not-installed'"
        x-text="claudeStatusText"
      ></span>
      <span class="obplugin-runtime-actions">
        <button
          class="obplugin-icon-btn"
          type="button"
          data-tip="打开安装目录"
          x-show="claudeInstalled"
          x-on:click="openClaudeFolder"
        >
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h4l2 2h6a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5v-9Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
          </svg>
          <span class="obplugin-sr-only">打开安装目录</span>
        </button>
        <button
          class="obplugin-btn obplugin-btn--small"
          type="button"
          x-show="claudeInstalled === false"
          x-bind:disabled="runtimeBusy"
          x-on:click="installClaude"
        >安装</button>
        <button
          class="obplugin-icon-btn"
          type="button"
          data-tip="测试连接（握手一次）"
          x-show="claudeInstalled"
          x-bind:disabled="runtimeBusy"
          x-on:click="testClaude"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8Z"/>
          </svg>
          <span class="obplugin-sr-only">测试连接</span>
        </button>
        <button
          class="obplugin-icon-btn"
          type="button"
          data-tip="卸载运行时"
          x-show="claudeInstalled"
          x-bind:disabled="runtimeBusy"
          x-on:click="uninstallClaude"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>
          </svg>
          <span class="obplugin-sr-only">卸载</span>
        </button>
      </span>
    </div>

    <div class="obplugin-runtime-row">
      <label class="obplugin-runtime-main">
        <input
          type="radio"
          name="obplugin-runtime"
          value="deepseek-harness"
          x-model="runtimeId"
          x-on:change="persistRuntime"
        />
        <span class="obplugin-runtime-text">
          <span class="obplugin-row-title">DeepSeek Harness</span>
          <span class="obplugin-runtime-desc">DeepSeek 官方 agent · 自动下载便携 Node</span>
        </span>
      </label>
      <span
        class="obplugin-acp-status"
        x-bind:data-state="dshInstalled ? 'installed' : 'not-installed'"
        x-text="dshStatusText"
      ></span>
      <span class="obplugin-runtime-actions">
        <button
          class="obplugin-icon-btn"
          type="button"
          data-tip="打开安装目录"
          x-show="dshInstalled"
          x-on:click="openDshFolder"
        >
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h4l2 2h6a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5v-9Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
          </svg>
          <span class="obplugin-sr-only">打开安装目录</span>
        </button>
        <button
          class="obplugin-btn obplugin-btn--small"
          type="button"
          x-show="dshInstalled === false"
          x-bind:disabled="runtimeBusy"
          x-on:click="installDsh"
        >安装</button>
        <button
          class="obplugin-icon-btn"
          type="button"
          data-tip="测试连接（握手一次）"
          x-show="dshInstalled"
          x-bind:disabled="runtimeBusy"
          x-on:click="testDsh"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8Z"/>
          </svg>
          <span class="obplugin-sr-only">测试连接</span>
        </button>
        <button
          class="obplugin-icon-btn"
          type="button"
          data-tip="卸载运行时"
          x-show="dshManaged"
          x-bind:disabled="runtimeBusy"
          x-on:click="uninstallDsh"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>
          </svg>
          <span class="obplugin-sr-only">卸载</span>
        </button>
      </span>
    </div>

    <div class="obplugin-runtime-row obplugin-runtime-row--muted">
      <div class="obplugin-runtime-main">
        <span class="obplugin-runtime-text">
          <span class="obplugin-row-title">Codex CLI · Gemini CLI · Qwen Code</span>
          <span class="obplugin-runtime-desc">CLI 传输层已就绪，后续版本开放安装</span>
        </span>
      </div>
      <span class="obplugin-acp-status" data-state="not-installed">即将支持</span>
    </div>

    <div class="obplugin-runtime-progress" x-show="runtimeProgressVisible">
      <div class="obplugin-progress-track">
        <div class="obplugin-progress-fill" x-bind:style="runtimeProgressStyle"></div>
      </div>
      <div class="obplugin-progress-row">
        <span class="obplugin-progress-text" x-text="runtimeProgressText"></span>
        <button
          class="obplugin-btn obplugin-btn--small obplugin-btn--secondary"
          type="button"
          x-show="runtimeCanCancel"
          x-on:click="cancelRuntime"
        >取消</button>
      </div>
    </div>

    <div class="obplugin-card-desc" x-show="runtimeReady === false">
      已启用 ACP，但当前选中的运行时还没安装；安装完成后对话才会走代理。
    </div>
    </div>
  </div>`;
}
