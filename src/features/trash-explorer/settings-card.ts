/** 「回收站浏览器」设置卡片：没有可调参数，只说明使用前提与恢复路径规则。 */
import { featureCardHeader } from "../../core/settings/feature-card";

export function trashExplorerCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "trash-explorer",
    title: "回收站浏览器",
    desc: "在侧边栏浏览 Obsidian 本地回收站（.trash），找回或彻底删除已删除的文件",
    help: [
      "需要先在「设置 → 文件与链接 → 删除文件」选择「移到 Obsidian 回收站」；系统回收站与本功能无关",
      "Obsidian 删除文件时会直接放进 .trash 根目录，原目录信息可能已丢失；恢复时按 .trash 里的相对路径还原（例如 .trash/Recipes/华夫饼.md → Recipes/华夫饼.md）",
      "恢复遇到同名文件会拒绝执行，需要先改名或永久删除现有文件",
    ],
  })}
  </div>`;
}
