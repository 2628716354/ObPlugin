import fs from "fs";
const p = "src/features/export/settings-card.ts";
const src = fs.readFileSync(p, "utf8");
const start = src.indexOf("    <div class=\"obplugin-divider\"></div>");
const end = src.indexOf("  </div>`;", start);
console.log(start, end);
