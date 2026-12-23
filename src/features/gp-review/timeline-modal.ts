/**
 * GP复盘「流水记录」弹窗：点左栏股票条目上的流水图标打开，
 * 按日期分组倒序展示该股票的全部流水卡片；卡片右侧详情图标再弹
 * `GpRecordModal` 查看完整字段 / 编辑保存 / 删除。
 */
import type { App } from "obsidian";
import { createIconButton } from "../../core/ui/icon-button";
import { Modal } from "../../core/ui/modal";
import { GpRecordModal } from "./record-modal";
import {
  GP_STATUSES,
  isGpDate,
  recordClockPart,
  recordDatePart,
  type GpEntryView,
  type GpField,
  type GpRecordView,
} from "./core";

export interface TimelineModalOptions {
  stockName: string;
  fields: readonly GpField[];
  /** 每次渲染取最新条目（记录详情弹窗保存 / 删除后父界面已更新 doc） */
  getEntry: () => GpEntryView | undefined;
  onSaveRecord: (time: string, values: Record<string, string>) => Promise<boolean>;
  onDeleteRecord: (time: string) => Promise<boolean>;
}

const WEEKDAYS = "日一二三四五六";

export class GpTimelineModal extends Modal {
  constructor(
    app: App,
    private readonly options: TimelineModalOptions,
  ) {
    super(app);
    this.modalEl.classList.add("obplugin-gp-timeline-modal");
  }

  onOpen(): void {
    this.titleEl.setText("流水记录");
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private weekdayLabel(date: string): string {
    if (!isGpDate(date)) return "";
    const [year, month, day] = date.split("-").map(Number);
    return `周${WEEKDAYS[new Date(year, month - 1, day).getDay()]}`;
  }

  private render(): void {
    this.contentEl.empty();
    const entry = this.options.getEntry();
    if (!entry) {
      this.contentEl.createDiv({
        cls: "obplugin-gp-empty",
        text: `股票「${this.options.stockName}」已不存在`,
      });
      return;
    }

    const head = this.contentEl.createDiv({ cls: "obplugin-gp-timeline-modal-head" });
    head.createSpan({ cls: "obplugin-gp-stock-name", text: entry.name });
    const status = entry.status ?? "候选";
    head.createSpan({
      cls: `obplugin-gp-badge is-${Math.max(0, GP_STATUSES.indexOf(status))}`,
      text: status,
    });
    head.createSpan({
      cls: "obplugin-gp-count",
      text: `共 ${entry.records.length} 条`,
    });

    if (entry.records.length === 0) {
      this.contentEl.createDiv({
        cls: "obplugin-gp-empty",
        text: "还没有流水记录，回到复盘界面在「记一条」里记录",
      });
      return;
    }

    const timeline = this.contentEl.createDiv({ cls: "obplugin-gp-timeline" });
    const records = [...entry.records].sort((a, b) => b.time.localeCompare(a.time));
    let currentDate = "";
    for (const record of records) {
      const date = recordDatePart(record.time);
      if (date !== currentDate) {
        currentDate = date;
        const heading = timeline.createDiv({ cls: "obplugin-gp-day" });
        heading.createSpan({ cls: "obplugin-gp-day-title", text: date });
        heading.createSpan({ cls: "obplugin-gp-count", text: this.weekdayLabel(date) });
      }
      const card = timeline.createDiv({ cls: "obplugin-gp-card" });
      this.renderCard(card, entry.name, record);
    }
  }

  private renderCard(card: HTMLElement, stockName: string, record: GpRecordView): void {
    const head = card.createDiv({ cls: "obplugin-gp-card-head" });
    const clock = recordClockPart(record.time);
    head.createSpan({
      cls: `obplugin-gp-card-time${clock ? "" : " is-legacy"}`,
      text: clock || "时间未记",
    });
    const summary: string[] = [];
    for (const field of this.options.fields) {
      const value = record.fields[field.label]?.trim() ?? "";
      if (value) summary.push(`${field.label}：${value.replace(/\s+/g, " ")}`);
    }
    head.createSpan({
      cls: `obplugin-gp-card-summary${summary.length ? "" : " is-empty"}`,
      text: summary.length ? summary.join(" · ") : "（未填字段）",
    });
    createIconButton(head, {
      icon: "file-text",
      tooltip: "查看记录详情",
      cls: "obplugin-gp-card-open",
      preventDefault: true,
      onClick: () => this.openRecordModal(stockName, record),
    });
  }

  private openRecordModal(stockName: string, record: GpRecordView): void {
    new GpRecordModal(this.app, {
      stockName,
      time: record.time,
      fields: this.options.fields,
      values: { ...record.fields },
      onSave: async (values) => {
        const ok = await this.options.onSaveRecord(record.time, values);
        if (ok) this.render();
        return ok;
      },
      onDelete: async () => {
        const ok = await this.options.onDeleteRecord(record.time);
        if (ok) this.render();
        return ok;
      },
    }).open();
  }
}
