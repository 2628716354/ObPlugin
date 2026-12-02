/**
 * LLM「高级设置」二级弹窗。
 *
 * 主设置卡片只保留服务商 + API Key；协议、地址、模型、采样参数、策略与 ACP
 * 都收在这里。使用原生 DOM，避免把 Alpine 作用域带进 Modal（CSP 构建更稳）。
 */
import { App, Modal, Notice } from "obsidian";
import type { FeatureHost } from "../../../core/feature";
import { LLM_PRESETS, inferPreset } from "../llm/presets";

export class AdvancedSettingsModal extends Modal {
  constructor(
    app: App,
    private readonly plugin: FeatureHost,
    private readonly onSaved: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const llm = this.plugin.settings.llm;
    const activeApi = llm.provider === "anthropic" ? llm.anthropic : llm.openai;

    this.titleEl.setText("LLM 高级设置");
    const root = this.contentEl.createDiv({ cls: "obplugin-advanced" });
    root.createEl("p", {
      cls: "obplugin-advanced-note",
      text: "日常使用只需在主界面上粘贴密钥；这里用于微调参数或接入自定义服务。",
    });

    const protocol = addSelect(
      root,
      "接口协议",
      [
        ["openai", "OpenAI 兼容"],
        ["anthropic", "Anthropic"],
      ],
      llm.provider,
    );
    const baseUrl = addInput(root, "Base URL", activeApi.baseUrl, "https://api.deepseek.com/v1");
    const model = addInput(root, "模型", activeApi.model, "deepseek-flash");
    // 切换协议时自动带出该协议已保存的地址与模型，减少手填
    protocol.addEventListener("change", () => {
      const next = protocol.value === "anthropic" ? llm.anthropic : llm.openai;
      baseUrl.value = next.baseUrl;
      model.value = next.model;
    });
    const modelList = root.createEl("datalist", { attr: { id: "obplugin-model-options" } });
    for (const id of ["deepseek-flash", "deepseek-v4-pro", "gpt-4o-mini", "claude-sonnet-4-5"]) {
      modelList.createEl("option", { value: id });
    }
    model.setAttribute("list", "obplugin-model-options");

    const temperature = addInput(root, "温度（0~2）", String(llm.temperature), "0.7", "number");
    temperature.step = "0.1";
    temperature.min = "0";
    temperature.max = "2";

    const maxTokens = addInput(root, "最大回复 token", String(llm.maxTokens), "4096", "number");
    maxTokens.min = "1";

    const budget = addInput(root, "上下文预算（token）", String(llm.contextTokenBudget), "32000", "number");
    budget.min = "1000";

    const systemPrompt = addTextarea(root, "系统提示词", llm.systemPrompt, 4);

    const writePolicy = addSelect(
      root,
      "写文件策略",
      [
        ["prompt", "每次确认"],
        ["allow", "自动允许"],
      ],
      llm.writePolicy,
    );
    const terminalPolicy = addSelect(
      root,
      "终端命令策略",
      [
        ["prompt", "每次确认"],
        ["allow", "自动允许"],
      ],
      llm.terminalPolicy,
    );
    const wikiRoot = addInput(root, "Wiki 根目录", llm.wikiRoot, "LLM Wiki");

    // ACP 默认折叠，避免干扰只想用 API 的用户
    const details = root.createEl("details", { cls: "obplugin-advanced-section" });
    details.createEl("summary", { text: "ACP 代理（实验功能，默认关闭）" });
    details.createEl("p", {
      cls: "obplugin-advanced-note",
      text: "需要本机安装 Node/npx 与对应的 ACP agent；它与上方 API Key 不是同一套凭证，DeepSeek Key 不能直接用于 ACP。",
    });

    const enableRow = details.createEl("label", { cls: "obplugin-advanced-check" });
    const enableAcp = enableRow.createEl("input", { type: "checkbox" });
    enableAcp.checked = llm.mode === "acp";
    enableRow.appendText("启用 ACP 代理（仅桌面端）");

    const acpCommand = addInput(details, "启动命令", llm.acp.command, "npx");
    const acpArgs = addInput(details, "启动参数", llm.acp.args, "-y @zed-industries/claude-code-acp");
    const acpEnv = addTextarea(details, "环境变量（KEY=VALUE 每行一条）", llm.acp.env, 3);
    const acpTimeout = addInput(
      details,
      "请求超时（毫秒）",
      String(llm.acp.timeoutMs),
      "120000",
      "number",
    );
    acpTimeout.min = "1000";
    acpTimeout.step = "1000";

    const actions = root.createDiv({ cls: "obplugin-chat-modal-actions" });
    actions.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
    const save = actions.createEl("button", { text: "保存", cls: "mod-cta" });
    save.addEventListener("click", () => {
      void this.save({
        protocol: protocol.value === "anthropic" ? "anthropic" : "openai",
        baseUrl: baseUrl.value,
        model: model.value,
        temperature: temperature.value,
        maxTokens: maxTokens.value,
        budget: budget.value,
        systemPrompt: systemPrompt.value,
        writePolicy: writePolicy.value,
        terminalPolicy: terminalPolicy.value,
        wikiRoot: wikiRoot.value,
        enableAcp: enableAcp.checked,
        acpCommand: acpCommand.value,
        acpArgs: acpArgs.value,
        acpEnv: acpEnv.value,
        acpTimeout: acpTimeout.value,
      });
    });
  }

  private async save(values: {
    protocol: "openai" | "anthropic";
    baseUrl: string;
    model: string;
    temperature: string;
    maxTokens: string;
    budget: string;
    systemPrompt: string;
    writePolicy: string;
    terminalPolicy: string;
    wikiRoot: string;
    enableAcp: boolean;
    acpCommand: string;
    acpArgs: string;
    acpEnv: string;
    acpTimeout: string;
  }): Promise<void> {
    const llm = this.plugin.settings.llm;
    llm.provider = values.protocol;

    const fallbackPreset =
      values.protocol === "anthropic" ? LLM_PRESETS.anthropic : LLM_PRESETS.deepseek;
    const api = values.protocol === "anthropic" ? llm.anthropic : llm.openai;
    api.baseUrl = values.baseUrl.trim() || fallbackPreset.baseUrl;
    api.model = values.model.trim() || fallbackPreset.model;

    // 地址与模型变了就重新推断预设，主界面下拉会跟着更新
    const previousKey = api.apiKey;
    llm.preset = inferPreset(llm.provider, api.baseUrl);
    // 根密钥随预设走：新预设还没有密钥时沿用当前这份，避免切个地址就丢 Key
    if (!llm.keys[llm.preset]) llm.keys[llm.preset] = previousKey;
    api.apiKey = llm.keys[llm.preset];

    const temperature = Number(values.temperature);
    if (Number.isFinite(temperature)) {
      llm.temperature = Math.min(2, Math.max(0, temperature));
    }
    const maxTokens = Number(values.maxTokens);
    if (Number.isFinite(maxTokens)) {
      llm.maxTokens = Math.min(131072, Math.max(1, Math.round(maxTokens)));
    }
    const budget = Number(values.budget);
    if (Number.isFinite(budget)) {
      llm.contextTokenBudget = Math.min(1000000, Math.max(1000, Math.round(budget)));
    }
    llm.systemPrompt = values.systemPrompt;
    llm.writePolicy = values.writePolicy === "allow" ? "allow" : "prompt";
    llm.terminalPolicy = values.terminalPolicy === "allow" ? "allow" : "prompt";
    llm.wikiRoot = values.wikiRoot.trim() || "LLM Wiki";

    llm.mode = values.enableAcp ? "acp" : "api";
    llm.acp.command = values.acpCommand.trim() || "npx";
    llm.acp.args = values.acpArgs.trim() || "-y @zed-industries/claude-code-acp";
    llm.acp.env = values.acpEnv.replace(/\r\n/g, "\n").trim();

    const timeout = Number(values.acpTimeout);
    if (Number.isFinite(timeout)) {
      llm.acp.timeoutMs = Math.min(600000, Math.max(1000, Math.round(timeout)));
    }

    await this.plugin.saveSettings();
    this.onSaved();
    new Notice("LLM 高级设置已保存", 3000);
    this.close();
  }
}

function addInput(
  parent: HTMLElement,
  label: string,
  value: string,
  placeholder: string,
  type = "text",
): HTMLInputElement {
  const field = fieldShell(parent, label);
  return field.createEl("input", {
    cls: "obplugin-input",
    type,
    value,
    placeholder,
  });
}

function addTextarea(
  parent: HTMLElement,
  label: string,
  value: string,
  rows: number,
): HTMLTextAreaElement {
  const field = fieldShell(parent, label);
  const textarea = field.createEl("textarea", { cls: "obplugin-input obplugin-textarea" });
  textarea.rows = rows;
  textarea.value = value;
  return textarea;
}

function addSelect(
  parent: HTMLElement,
  label: string,
  options: [string, string][],
  value: string,
): HTMLSelectElement {
  const field = fieldShell(parent, label);
  const select = field.createEl("select", { cls: "dropdown" });
  for (const [optionValue, text] of options) {
    select.createEl("option", { value: optionValue, text });
  }
  select.value = value;
  return select;
}

function fieldShell(parent: HTMLElement, label: string): HTMLElement {
  const field = parent.createDiv({ cls: "obplugin-advanced-field" });
  field.createDiv({ cls: "obplugin-advanced-label", text: label });
  return field;
}
