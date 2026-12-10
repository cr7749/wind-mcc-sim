// 本機靜態伺服器：提供網頁、GeoJSON、設定檔與 MapLibre，另外代抓台電即時發電量（/api/taipower-wind）。
// AIS 資料由瀏覽器直接連 Open Waters，不經過這裡。只綁 127.0.0.1，不對外。
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const config = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"));
const PORT = Number(process.env.PORT) || config.port || 3000;

const ROUTES = [
  ["/vendor/maplibre-gl/", path.join(ROOT, "node_modules", "maplibre-gl", "dist")],
  ["/data/", path.join(ROOT, "data")],
  ["/", path.join(ROOT, "public")],
];
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".geojson": "application/geo+json; charset=utf-8", ".png": "image/png",
  ".svg": "image/svg+xml", ".map": "application/json",
};

// 台電「各機組發電量即時資訊」（政府資料開放平台，約 10 分鐘更新）。台電沒開 CORS，瀏覽器不能直接抓，
// 所以由本機伺服器代抓，只回風力機組，快取 5 分鐘。GitHub Pages 沒有這個路徑，網頁會改用推估值。
const TAIPOWER_URL = "https://service.taipower.com.tw/data/opendata/apply/file/d006001/001.json";
const tp = { at: 0, body: null, pending: null };
async function taipowerWind() {
  if (tp.body && Date.now() - tp.at < 5 * 60000) return tp.body;
  if (!tp.pending) {
    tp.pending = (async () => {
      const r = await fetch(TAIPOWER_URL, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`台電 HTTP ${r.status}`);
      const d = JSON.parse((await r.text()).replace(/^﻿/, ""));
      const units = d.aaData.filter((x) => x["機組類型"] === "風力").map((x) => ({
        name: x["機組名稱"], cap: x["裝置容量(MW)"], mw: x["淨發電量(MW)"], note: (x["備註"] || "").trim(),
      }));
      tp.body = JSON.stringify({ time: d.DateTime, fetched: new Date().toISOString(), source: TAIPOWER_URL, units });
      tp.at = Date.now();
      return tp.body;
    })().finally(() => { tp.pending = null; });
  }
  return tp.pending;
}

http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  if (url === "/config.json") return send(res, path.join(ROOT, "config.json"));
  if (url === "/api/taipower-wind") {
    taipowerWind().then(
      (body) => res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" }).end(body),
      (e) => res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: String(e.message || e) })),
    );
    return;
  }
  for (const [prefix, dir] of ROUTES) {
    if (!url.startsWith(prefix)) continue;
    const rel = url.slice(prefix.length) || "index.html";
    const file = path.normalize(path.join(dir, rel));
    if (!file.startsWith(dir)) break; // 不允許跳出資料夾
    return send(res, file);
  }
  res.writeHead(404).end("not found");
}).listen(PORT, "127.0.0.1", () => {
  console.log(`MCC 已啟動：http://localhost:${PORT}`);
});

function send(res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return res.writeHead(404).end("not found");
    res.writeHead(200, {
      "Content-Type": TYPES[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(file).pipe(res);
  });
}
