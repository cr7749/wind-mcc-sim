// 把名冊裡的船用假船位放進 3D 畫面，逐艘截圖檢查外型
// 用法：node tools/shoot_ships.js <輸出資料夾> <MMSI> [MMSI…]。需要 Playwright；船位是假的，不連 AIS
const { spawn } = require("child_process");
const path = require("path");
const { chromium } = require("playwright");
const [out, ...ids] = process.argv.slice(2), PORT = 8141, root = path.join(__dirname, "..");
const fleet = ids.map((m, i) => ({ mmsi: +m, lat: 24.1 - 0.012 * (i % 4), lon: 120.03 + 0.012 * (i >> 2) }));
if (!fleet.length) { console.error("用法：node tools/shoot_ships.js <輸出資料夾> <MMSI> [MMSI…]"); process.exit(1); }
(async () => {
  const srv = spawn(process.execPath, ["server.js"], { cwd: root, env: { ...process.env, PORT }, stdio: "ignore" });
  let b;
  try {
    await new Promise((r) => setTimeout(r, 1000));
    b = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    const p = await b.newPage({ viewport: { width: 800, height: 500 } }), errors = [];
    p.on("pageerror", (e) => errors.push(String(e)));
    await p.route((u) => u.port !== String(PORT), (r) => r.abort());
    await p.routeWebSocket((u) => u.port !== String(PORT), (ws) => ws.onMessage((m) => {
      if (JSON.parse(m).type !== "subscribe") return;
      for (const x of fleet) {
        const e = { type: "event", mmsi: x.mmsi, time: new Date().toISOString(), source: "test", attribution: "測試假資料", lat: x.lat, lon: x.lon };
        ws.send(JSON.stringify({ ...e, msg_type: "ShipStaticData", message: { Name: `TEST ${x.mmsi}`, Type: 90 } }));
        ws.send(JSON.stringify({ ...e, msg_type: "PositionReport", message: { Sog: 0, Cog: 0, TrueHeading: 60, NavigationalStatus: 0 } }));
      }
    }));
    await p.goto(`http://localhost:${PORT}/`);
    await p.waitForTimeout(3500);
    await p.evaluate(() => Farm3D.open("gc_se"));
    await p.waitForFunction(() => document.querySelector(".v3-msg")?.hidden, null, { timeout: 60000 });
    for (const x of fleet) {
      await p.evaluate((m) => Farm3D.scene().select(m), x.mmsi);
      await p.waitForTimeout(200);
      await p.click(".v3-fly");
      await p.waitForTimeout(3500);
      console.log(x.mmsi, await p.evaluate((m) => { const v = S.vessels.get(m), k = shipKind(v); return `${k?.ship?.name || "名冊沒有"}・${kindLabel(v)}・外型 ${k?.ship?.shape || k?.kind}・${JSON.stringify(shipSize(v))}`; }, x.mmsi));
      const hide = await p.addStyleTag({ content: ".v3-bottom,.v3-pill{visibility:hidden!important}.v3-mini2d>button{visibility:hidden!important}" });
      await p.screenshot({ path: path.join(out, `ship-${x.mmsi}.png`), timeout: 60000 });
      await hide.evaluate((el) => el.remove());
    }
    console.log("errors", errors);
    if (errors.length) process.exitCode = 1;
  } finally { await b?.close(); srv.kill(); }
})().catch((e) => { console.error(e); process.exit(1); });
