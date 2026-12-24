/**
 * 「GP复盘」设置卡片：选择二级界面的数据源文件与目标复盘文件。
 * 二级界面由侧边栏图标或命令面板触发。
 */
import { featureCardHeader } from "../../core/settings/feature-card";
import { RUNTIME_ICONS, runtimeIconButton } from "../../core/settings/runtime-block";
import { settingRow } from "../../core/settings/setting-row";

export function gpReviewSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "gp-review",
    title: "GP复盘",
    desc: "按数据源表格生成复盘录入界面，把股票条目写进目标 Markdown 的「候选 / 持有中 / 归档」三个区块",
    help: [
      "入口：左侧功能区「GP复盘」图标，或命令面板「GP复盘：打开复盘界面」（可在卡片齿轮的能力清单里隐藏 / 改名 / 换图标）",
      "数据源文件：表头含「左列 | 类型」的 Markdown 表格，可加「ID」和「宽度」列（如 | ID | 左列 | 类型 | 宽度 |）；左列是展示别名、类型填「枚举」或「文本」、宽度填百分比；枚举字段下面「左列留空」的每一行填选项（如 红 / 黄 / 绿）",
      "ID 列是字段唯一标识：改了「左列」展示别名后，目标复盘文件按 ID 原地改列名并迁移已有值，不会新旧别名各占一列；ID 不能重复，不填 ID 时按展示名识别",
      "目标复盘文件：以「# 候选」「# 持有中」「# 归档」三个一级标题分块，每只股票是「## 股票名称」小节，下面是时间流水表格（| 时间 | 字段… |）；文件不存在时自动创建模板",
    ],
  })}

    <div class="obplugin-divider"></div>
    <div class="obplugin-settings-rows">
      ${settingRow({
        title: "二级界面数据源",
        inline: true,
        tip: "选择含「左列 | 类型」表格的 Markdown 笔记，表格会自动翻译成二级界面的字段与选项",
        control: `
          <div class="obplugin-gp-pick-row">
            <span class="obplugin-row-value" x-text="gpReviewDataSource"></span>
            ${runtimeIconButton({
              icon: RUNTIME_ICONS.folder,
              tip: "选择二级界面数据源文件",
              onClick: "pickGpReviewDataSource",
            })}
          </div>`,
      })}
      ${settingRow({
        title: "目标复盘文件",
        inline: true,
        tip: "复盘条目写入这个 Markdown 文件；切换状态会移动对应股票小节的位置。留空的文件会自动创建含三个一级标题的模板",
        control: `
          <div class="obplugin-gp-pick-row">
            <span class="obplugin-row-value" x-text="gpReviewTarget"></span>
            ${runtimeIconButton({
              icon: RUNTIME_ICONS.folder,
              tip: "选择目标复盘文件",
              onClick: "pickGpReviewTarget",
            })}
          </div>`,
      })}
    </div>
  </div>`;
}
