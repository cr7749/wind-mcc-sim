// 抓台電風力機組即時發電量，寫成 JSON（GitHub Actions 每 30 分鐘跑一次，結果覆蓋推到 data 分支）。
// 用法：node tools/fetch_taipower.js 輸出檔 [--from 已下載的台電原始 JSON]
//   排程用 curl 先下載（連線逾時較長、可重試、能印出連線細節），再用 --from 交給這裡整理。
const fs = require("fs");
const path = require("path");
const { fetchWind, parseWind } = require("../lib/taipower");

const args = process.argv.slice(2);
const fi = args.indexOf("--from");
const from = fi >= 0 ? args.splice(fi, 2)[1] : null;
const out = args[0] || "taipower_wind.json";
const job = from ? Promise.resolve().then(() => parseWind(fs.readFileSync(from, "utf8"))) : fetchWind();
job.then((d) => {
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(d));
  console.log(`台電資料時間 ${d.time}，風力機組 ${d.units.length} 個 → ${out}`);
}, (e) => {
  console.error(`抓台電失敗：${e.message || e}${e.cause ? `（${e.cause.code || e.cause.message}）` : ""}`);
  process.exit(1);
});
