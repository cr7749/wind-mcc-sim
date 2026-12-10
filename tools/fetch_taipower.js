// 抓台電風力機組即時發電量，寫成 JSON（GitHub Actions 每 30 分鐘跑一次，結果覆蓋推到 data 分支）。
// 用法：node tools/fetch_taipower.js 輸出檔
const fs = require("fs");
const path = require("path");
const { fetchWind } = require("../lib/taipower");

const out = process.argv[2] || "taipower_wind.json";
fetchWind().then((d) => {
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(d));
  console.log(`台電資料時間 ${d.time}，風力機組 ${d.units.length} 個 → ${out}`);
}, (e) => {
  console.error(`抓台電失敗：${e.message || e}`);
  process.exit(1);
});
