// 台電「各機組發電量即時資訊」（政府資料開放平台，約 10 分鐘更新）只取風力機組。
// 本機伺服器（/api/taipower-wind）和 GitHub Actions 排程（tools/fetch_taipower.js → data 分支）共用。
const TAIPOWER_URL = "https://service.taipower.com.tw/data/opendata/apply/file/d006001/001.json";

// 台電原始 JSON 文字 → 只留風力機組
function parseWind(text) {
  const d = JSON.parse(text.replace(/^﻿/, ""));
  const units = d.aaData.filter((x) => x["機組類型"] === "風力").map((x) => ({
    name: x["機組名稱"], cap: x["裝置容量(MW)"], mw: x["淨發電量(MW)"], note: (x["備註"] || "").trim(),
  }));
  if (!units.length) throw new Error("台電資料裡沒有風力機組");
  return { time: d.DateTime, fetched: new Date().toISOString(), source: TAIPOWER_URL, units };
}

async function fetchWind() {
  const r = await fetch(TAIPOWER_URL, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`台電 HTTP ${r.status}`);
  return parseWind(await r.text());
}

module.exports = { TAIPOWER_URL, fetchWind, parseWind };
