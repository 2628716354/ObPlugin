/**
 * 整体配色方案管理弹窗。
 *
 * 主题的「整体配色」下拉只带作者内置的方案；这里让用户把当前整套外观（颜色、
 * 文件夹图标、开关、body class……）存成一份命名快照，保存后会作为额外选项出现在
 * 那个下拉里，也可以在这里直接应用 / 删除。
 */
import { App, ButtonComponent, Modal, Notice, Setting, TextComponent } from "obsidian";
import type { StyleScheme } from "../core/schemes";

export interface SchemeHost {
  getSchemes(): readonly StyleScheme[];
  /** 重新扫一遍方案文件：另一台机器新同步过来的方案不用重启就能看到 */
  reloadSchemes(): Promise<void>;
  /** 返回 null 表示当前没有任何可保存的设置值 */
  saveScheme(name: string): Promise<StyleScheme | null>;
  deleteScheme(id: string): Promise<void>;
  applyScheme(id: string): void;
}

function formatDate(timestamp: number): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export class StyleSchemeModal extends Modal {
  private listEl: HTMLElement | null = null;
  private nameInput: TextComponent | null = null;

  constructor(
    app: App,
    private readonly host: SchemeHost,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("obplugin-scheme-modal");
    this.titleEl.setText("整体配色方案");

    this.contentEl.createEl("p", {
      cls: "obplugin-scheme-desc",
      text: "把当前全部样式设置存成一套配色。保存后它会出现在主题「整体配色」下拉的末尾，之后一键切回。",
    });

    const create = this.contentEl.createDiv({ cls: "obplugin-scheme-create" });
    this.nameInput = new TextComponent(create).setPlaceholder("给这套配色起个名字");
    this.nameInput.inputEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.save();
      }
    });
    new ButtonComponent(create)
      .setButtonText("保存当前配色")
      .setCta()
      .onClick(() => this.save());

    this.listEl = this.contentEl.createDiv({ cls: "obplugin-scheme-list" });
    this.renderList();
    this.nameInput?.inputEl.focus();

    // 同步目录里可能刚多出别的设备存的方案，先刷新一次列表
    void this.host.reloadSchemes().then(() => this.renderList());
  }

  onClose(): void {
    this.contentEl.empty();
    this.listEl = null;
    this.nameInput = null;
  }

  private save(): void {
    void (async () => {
      const scheme = await this.host.saveScheme(this.nameInput?.getValue() ?? "");
      if (!scheme) {
        new Notice("当前还没有任何调整过的样式设置，先改几项再保存", 4000);
        return;
      }
      this.nameInput?.setValue("");
      this.renderList();
      new Notice(`已保存配色方案「${scheme.name}」，可在「整体配色」下拉里选择`, 4000);
    })();
  }

  private renderList(): void {
    const list = this.listEl;
    if (!list) return;
    list.empty();

    const schemes = this.host.getSchemes();
    if (!schemes.length) {
      list.createDiv({ cls: "obplugin-scheme-empty", text: "还没有保存过配色方案" });
      return;
    }

    for (const scheme of schemes) {
      const count = Object.keys(scheme.values).length;
      const desc = [`${count} 项设置`, formatDate(scheme.createdAt)].filter(Boolean).join(" · ");
      const setting = new Setting(list).setName(scheme.name).setDesc(desc);

      setting.addButton((button) => {
        button.setButtonText("应用").onClick(() => {
          this.host.applyScheme(scheme.id);
          this.close();
        });
      });

      setting.addButton((button) => {
        button.setButtonText("删除").setClass("mod-warning").onClick(() => {
          if (button.buttonEl.dataset.confirm !== "1") {
            button.buttonEl.dataset.confirm = "1";
            button.setButtonText("确认删除");
            window.setTimeout(() => {
              if (button.buttonEl.isConnected) {
                button.buttonEl.dataset.confirm = "";
                button.setButtonText("删除");
              }
            }, 3000);
            return;
          }
          void this.host
            .deleteScheme(scheme.id)
            .then(() => this.renderList());
        });
      });
    }
  }
}
