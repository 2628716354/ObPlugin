/**
 * 「Wiki 维护」设置卡片（主界面）。
 *
 * - 顶部：服务商 + API Key，粘贴即用
 * - 全局设置：Wiki 根目录 / 标签 / 斜杠命令，对所有模型生效
 * - ACP：一键下载官方独立运行时，自动复用当前密钥，无需手填参数
 * 单模型的协议、地址、采样参数仍收在「高级设置」弹窗。
 */
import { featureCardHeader } from "../../core/settings/feature-card";
import {
  RUNTIME_ICONS as ROW_ICONS,
  runtimeIconButton,
  runtimeMoreButton,
  runtimeProgress,
  runtimeRow as runtimeCardRow,
} from "../../core/settings/runtime-block";
import { settingRow } from "../../core/settings/setting-row";

interface RuntimeRow {
  /** 运行时 id，命令都带这个参数 */
  id: string;
  name: string;
  /** 行说明：收进名称后的 ?（不再平铺） */
  help: string;
  /** 是否已安装（Alpine 表达式，如 claudeInstalled） */
  installed: string;
  /** 状态文案字段（如 claudeStatusText） */
  statusText: string;
  /** 卸载按钮的显示条件，默认与已安装一致 */
  managed?: string;
}

const RUNTIMES: RuntimeRow[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    help: "ACP 适配器 · 支持权限确认、diff 与审计",
    installed: "claudeInstalled",
    statusText: "claudeStatusText",
  },
  {
    id: "deepseek-harness",
    name: "DeepSeek Harness",
    help: "DeepSeek 官方 agent · 自动下载便携 Node",
    installed: "dshInstalled",
    statusText: "dshStatusText",
    managed: "dshManaged",
  },
];

function runtimeRow(runtime: RuntimeRow): string {
  const managed = runtime.managed ?? runtime.installed;
  return runtimeCardRow({
    id: `acp-${runtime.id}`,
    title: runtime.name,
    help: runtime.help,
    radio: {
      name: "obplugin-runtime",
      value: runtime.id,
      model: "runtimeId",
      onChange: "persistRuntime",
    },
    statusText: runtime.statusText,
    statusState: `${runtime.installed} ? 'installed' : 'not-installed'`,
    // 行尾固定两个位置：打开所在位置 + 检查更新 / 下载（已安装与未安装二选一）
    primary: [
      runtimeIconButton({
        icon: ROW_ICONS.folder,
        tip: "打开所在位置",
        show: runtime.installed,
        onClick: `openRuntimeFolder('${runtime.id}')`,
      }),
      runtimeIconButton({
        icon: ROW_ICONS.update,
        tip: runtime.managed
          ? "检查更新并下载（与插件期望的版本比较，有新版会自动升级）"
          : "本机已装的运行时由外部维护，插件不负责更新",
        show: runtime.installed,
        disabled: runtime.managed ? `runtimeBusy || !${runtime.managed}` : "runtimeBusy",
        onClick: `checkRuntimeUpdate('${runtime.id}')`,
      }),
      runtimeIconButton({
        icon: ROW_ICONS.download,
        tip: "下载并安装运行时（自动复用当前服务商密钥，装好后离线可用）",
        show: `${runtime.installed} === false`,
        disabled: "runtimeBusy",
        onClick: `installRuntime('${runtime.id}')`,
      }),
    ].join("\n        "),
    more: [
      runtimeMoreButton({
        icon: ROW_ICONS.test,
        label: "测试",
        show: runtime.installed,
        disabled: "runtimeBusy",
        onClick: `testRuntime('${runtime.id}')`,
      }),
      runtimeMoreButton({
        icon: ROW_ICONS.trash,
        label: "删除",
        danger: true,
        show: managed,
        disabled: "runtimeBusy",
        onClick: `uninstallRuntime('${runtime.id}')`,
      }),
    ].join("\n            "),
  });
}

export function wikiSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "wiki",
    title: "LLM 对话",
    desc: "选服务商、粘贴密钥即可使用，其余参数已用推荐值。内置 Wiki 斜杠命令，可在「全局设置 → 斜杠命令」中调整显示与顺序。",
  })}
${settingRow({
  title: "服务商",
  inline: true,
  tip: [
    "DeepSeek：默认 deepseek-flash（V4.1 Flash），只需粘贴密钥",
    "OpenAI / Anthropic：使用各自官方接口",
    "自定义：请在「高级设置」里填写 Base URL 与模型",
  ],
  control: `<select class="dropdown" x-model="llmPreset" x-on:change="onPresetChange">
        <option value="deepseek">DeepSeek</option>
        <option value="openai">OpenAI</option>
        <option value="anthropic">Anthropic</option>
        <option value="custom">自定义</option>
      </select>`,
})}
${settingRow({
  title: "API Key",
  tip: ["仅保存在本机 data.json，不会上传到任何第三方服务", "DeepSeek Key 形如 sk-..."],
  control: `<input
        class="obplugin-input"
        type="password"
        placeholder="粘贴 API Key，例如 sk-..."
        x-model="llmApiKey"
        x-on:change="persistLlm"
      />`,
})}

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

${settingRow({
  title: "Wiki 根目录",
  tip: [
    "Wiki 页面、索引、日志、标签索引与待办都放在该目录下；默认 AWiki",
    "留空表示直接使用 Vault 根目录（raw / wiki / drafts / legacy 会建在库根）",
  ],
  note: "留空 = Vault 根目录；注意与库里已有的同名文件夹或笔记冲突。",
  control: `<input
        class="obplugin-input"
        type="text"
        placeholder="AWiki"
        x-model="wikiRoot"
        x-on:change="persistPolicies"
      />`,
})}
${settingRow({
  title: "自动打标签",
  inline: true,
  tip: [
    "开启后 /ingest 会让模型为每个页面生成 2~N 个标签",
    "标签写入页面 frontmatter 的 tags 字段，小写、不带 #、支持 主题/子主题",
    "关闭后只维护 Wiki 链接，不生成标签",
  ],
  control: `<label class="obplugin-switch" data-tip="自动打标签">
        <input type="checkbox" x-model="tagsEnabled" x-on:change="persistTags" />
        <span class="obplugin-slider"></span>
      </label>`,
})}
${settingRow({
  title: "每页最多标签",
  inline: true,
  tip: ["范围 1~20，默认 5", "标签索引会写入 Wiki 根目录的 tags.md"],
  control: `<input
        class="obplugin-input"
        style="width: 96px"
        type="number"
        min="1"
        max="20"
        x-model="tagsMax"
        x-on:change="persistTags"
      />`,
})}
${settingRow({
  title: "斜杠命令",
  inline: true,
  tip: [
    "选择输入 / 时显示哪些 Wiki 命令，以及它们的排列顺序",
    "隐藏的命令仍可手动输入完整名称使用",
  ],
  control: `<div class="obplugin-slash-launch">
        <span class="obplugin-slash-summary" x-text="slashSummary"></span>
        <button class="obplugin-btn obplugin-btn--small obplugin-btn--secondary" type="button" x-on:click="openSlashCommandSettings">
          <span>管理</span>
        </button>
      </div>`,
})}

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
${RUNTIMES.map(runtimeRow).join("\n")}
${runtimeCardRow({
  id: "acp-soon",
  title: "Codex CLI · Gemini CLI · Qwen Code",
  help: "CLI 传输层已就绪，后续版本开放安装",
  statusText: "即将支持",
  statusState: "not-installed",
  statusLiteral: true,
  muted: true,
})}
${runtimeProgress({
  visible: "runtimeProgressVisible",
  style: "runtimeProgressStyle",
  text: "runtimeProgressText",
  cancel: { show: "runtimeCanCancel", onClick: "cancelRuntime" },
})}

    <div class="obplugin-card-desc" x-show="runtimeReady === false">
      已启用 ACP，但当前选中的运行时还没安装；安装完成后对话才会走代理。
    </div>
    </div>
  </div>`;
}
