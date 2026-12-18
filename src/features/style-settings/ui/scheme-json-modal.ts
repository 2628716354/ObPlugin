/**
 * 「从 JSON 新建配色方案」弹窗：接住 AI 生成的那段 JSON。
 *
 * 为什么单独做：`scheme-edit-modal` 只能改已有方案，空目录时用户没有地方粘贴；
 * 而 AI 生成的 JSON 常常带旧版本主题的 key，这里会按当前主题的键清单过滤掉，
 * 并明确告诉用户丢了几项，避免「存进去一半不生效」。
 */
import { App } from "obsidian";
import { sanitizeSettingValues, type StyleScheme } from "../core/schemes";
import type { SettingValues } from "../core/types";
import { addPasteButton } from "../../../core/ui/clipboard";
import { addActionButton } from "../../../core/ui/modal-actions";

import { Modal } from "../../../core/ui/modal";
import { Notice } from "../../../core/ui/notice";
import { Setting } from "../../../core/ui/setting";
import { TextAreaComponent } from "../../../core/ui/form";
export interface SchemeJsonHost {
  /** 当前主题真实存在的键（含 `@@light` / `@@dark`） */
  knownKeys: ReadonlySet<string>;
  createScheme(name: string, values: SettingValues): Promise<StyleScheme | null>;
  /** 保存成功后重画列表 */
  refresh(): void;
}

export class SchemeJsonModal extends Modal {
  constructor(
    app: App,
    private readonly host: SchemeJsonHost,
    private readonly onSaved?: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("modal-style-settings");
    this.titleEl.setText("从 JSON 新建配色方案");

    const head = new Setting(this.contentEl)
      .setName("粘贴 AI 返回的 JSON")
      .setDesc("支持 {\"name\",\"values\"} 或直接一段键值对象；不在当前主题里的 key 会被忽略。");

    const nameInput = this.contentEl.createEl("input", {
      type: "text",
      attr: { placeholder: "方案名称（留空则用 JSON 里的 name）", spellcheck: "false" },
      cls: "obplugin-scheme-json-name",
    });

    const area = new TextAreaComponent(this.contentEl).setPlaceholder(
      '{"name":"AI 配色","values":{"interface@@accent-color":"#7f6df2"}}',
    );
    area.inputEl.addClass("obplugin-scheme-json-text");

    const error = this.contentEl.createDiv({ cls: "style-settings-import-error" });
    // 这个弹窗的用途就是接住「刚从 AI 那边复制的一段 JSON」，给个一键粘贴入口
    addPasteButton(head.controlEl, area.inputEl, {
      tip: "粘贴剪贴板里的 JSON（整段替换）",
      onPasted: () => error.removeClass("active"),
    });
    const actions = this.contentEl.createDiv({ cls: "obplugin-style-settings-actions" });

    addActionButton(actions, {
      cls: "mod-cta",
      text: "保存为方案",
      onClick: () => {
        void (async () => {
          error.removeClass("active");
          let parsed: unknown;
          try {
            parsed = JSON.parse(area.inputEl.value.trim());
          } catch {
            error.addClass("active");
            error.setText("JSON 格式不正确，请检查括号与逗号");
            return;
          }
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            error.addClass("active");
            error.setText("JSON 顶层必须是对象");
            return;
          }
          const record = parsed as Record<string, unknown>;
          const wrapped =
            record.values && typeof record.values === "object" && !Array.isArray(record.values)
              ? (record.values as Record<string, unknown>)
              : record;
          const values = sanitizeSettingValues(wrapped);
          if (!Object.keys(values).length) {
            error.addClass("active");
            error.setText('至少要有一个形如 "分类@@设置" 的标量键值');
            return;
          }

          const unknown = Object.keys(values).filter((key) => !this.host.knownKeys.has(key));
          for (const key of unknown) delete values[key];
          if (!Object.keys(values).length) {
            error.addClass("active");
            error.setText(
              `这 ${unknown.length} 个 key 在当前主题里都不存在，请重新生成（主题版本可能不一致）`,
            );
            return;
          }

          const fallbackName =
            typeof record.name === "string" && record.name.trim() ? record.name.trim() : "AI 配色";
          const scheme = await this.host.createScheme(nameInput.value.trim() || fallbackName, values);
          if (!scheme) {
            error.addClass("active");
            error.setText("保存失败：没有有效设置值");
            return;
          }
          new Notice(
            unknown.length > 0
              ? `已保存「${scheme.name}」，忽略 ${unknown.length} 个当前主题不存在的 key`
              : `已保存「${scheme.name}」，可在「我的方案」里应用`,
            4000,
          );
          this.host.refresh();
          this.onSaved?.();
          this.close();
        })();
      },
    });

    this.contentEl.createDiv({
      cls: "obplugin-scheme-json-hint",
      text: "不知道有哪些 key？先在「当前主题的 Key 清单」弹窗里整段复制给 AI。",
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
