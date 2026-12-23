// 列出現在在風場裡、但名冊（data/vessels.json）沒有的船，給補名冊和 3D 外型用
// 用法：node tools/new_ships.js [聽幾秒，預設 60]。需要 Playwright；只印在畫面上，不存 AIS 資料
const { spawn } = require("child_process");
const path = require("path");
const { chromium } = require("playwright");
const PORT = 8140, secs = Math.max(10, +process.argv[2] || 60);
(async () => {
  const srv = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, PORT }, stdio: "ignore" });
  let b;
  try {
    await new Promise((r) => setTimeout(r, 1000));
    b = await chromium.launch();
    const p = await b.newPage();
    await p.goto(`http://localhost:${PORT}/`);
    await p.waitForTimeout(secs * 1000);
    const r = await p.evaluate(() => {
      const all = [...S.vessels.values()].filter((v) => v.lat != null), names = Object.fromEntries(S.farms.features.map((f) => [f.properties.id, `${f.properties.name_zh || f.properties.name || f.properties.id}`]));
      const inside = all.filter((v) => v.farms.size);
      return { upstream: S.upstream, roster: Roster.byMmsi.size, total: all.length, inside: inside.length,
        list: inside.filter((v) => !Roster.find(v)).map((v) => ({ mmsi: v.mmsi, imo: v.imo || null, name: v.name || null, type: shipTypeName(v.type), cat: shipCat(v.type), size: `${v.length || "?"}x${v.beam || "?"}`, sog: v.sog, farms: [...v.farms.keys()].map((k) => names[k] || k).join("、"), now: kindLabel(v) })) };
    });
    console.log(`AIS ${r.upstream}，名冊 ${r.roster} 個 MMSI，收到 ${r.total} 艘，風場內 ${r.inside} 艘`);
    if (!r.total || !r.roster) { console.log("沒收到船或名冊沒載入，這次結果不能當作「沒有新船」"); process.exitCode = 1; return; }
    const fish = r.list.filter((v) => v.cat === "fishing").length;
    const rows = r.list.filter((v) => v.cat !== "fishing");
    console.log(`名冊沒有的：${rows.length} 艘（另有漁船 ${fish} 艘不列）`);
    for (const v of rows) console.log([v.name || "（沒船名）", v.mmsi, `IMO ${v.imo || "—"}`, v.type, v.size, `${v.sog ?? "?"} 節`, v.farms, `目前顯示：${v.now}`].join(" | "));
  } finally { await b?.close(); srv.kill(); }
})().catch((e) => { console.error(e); process.exit(1); });
