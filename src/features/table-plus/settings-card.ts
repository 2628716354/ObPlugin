/** 「表格增强」设置卡片：全局默认样式；单表配置在阅读视图里直接操作 */
import { featureCardHeader } from "../../core/settings/feature-card";
import { settingRow } from "../../core/settings/setting-row";

function switchRow(
  title: string,
  tip: string,
  model: string,
  note?: string,
): string {
  return settingRow({
    title,
    tip,
    note,
    inline: true,
    control: `<label class="obplugin-switch">
        <input type="checkbox" x-model="${model}" x-on:change="persistTablePlus" />
        <span class="obplugin-slider"></span>
      </label>`,
  });
}

export function tablePlusSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "table-plus",
    title: "表格增强",
    desc: "列宽、颜色、对齐与表格样式；表格仍是标准 Markdown",
    help: [
      "阅读视图、实时预览与 PDF / EPUB 导出都会生效；编辑模式只补列宽、颜色与对齐，光标进入表格时显示 Markdown 源码，输入与增删行列仍由 Obsidian 负责",
      "列宽：阅读视图里拖动表头右侧边缘，双击手柄恢复自动",
      "颜色与对齐：在单元格上右键，可设底色、文字色、水平 / 垂直对齐；再次点同一颜色可取消",
      "单表样式：鼠标移到表格上，右上角工具条可切换斑马纹、三线表、紧凑、粘性表头、冻结首列；× 清除本表覆盖",
      "增强信息以一行 Obsidian 注释保存在表格下方（%% obplugin-table: {...} %%）：实时预览和阅读视图都不显示，只有源码模式能看到；删掉注释即可还原，不会改动表格正文",
      "表格内容被其他编辑器改动后，插件会拒绝写入并提示重新操作，不会整文件覆盖",
    ],
  })}

    <div class="obplugin-divider"></div>
    <div class="obplugin-settings-rows">
      ${switchRow(
        "启用表格增强",
        "关闭后阅读视图恢复 Obsidian 原生表格；已写入的注释保留，重新打开即可恢复",
        "tablePlusEnabled",
      )}
      ${switchRow("斑马纹", "默认给偶数行加浅底色；单表可在悬浮工具条里覆盖", "tablePlusZebra")}
      ${switchRow("三线表", "只保留顶线、表头下线与底线，适合正式文档", "tablePlusThreeLine")}
      ${switchRow("紧凑行高", "减小单元格上下内边距，一屏显示更多行", "tablePlusCompact")}
      ${switchRow("粘性表头", "长表格在阅读视图里滚动时表头保持可见（导出 PDF 自动重复表头）", "tablePlusSticky")}
      ${switchRow(
        "冻结首列",
        "宽表横向滚动时第一列保持可见；EPUB 等不支持的阅读器会自动降级为普通表格",
        "tablePlusFreeze",
      )}
    </div>
  </div>`;
}
