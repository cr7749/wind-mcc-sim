// 本機靜態伺服器：只提供網頁、GeoJSON、設定檔與 MapLibre。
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

http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  if (url === "/config.json") return send(res, path.join(ROOT, "config.json"));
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
