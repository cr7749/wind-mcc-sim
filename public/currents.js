// 海流箭頭：Open-Meteo Marine API 的表層海流（MeteoFrance SMOC 模式，約 8 km 網格，逐時，含潮流），瀏覽器直接抓。
// - 網格：台中外海每 0.1°（約 80 點）、台灣西部每 0.25°（約 165 點）；cell_selection=nearest，陸地點拿到空值就不畫。
// - 一次抓前 1 小時到未來 48 小時，每 3 小時重抓；畫面每 10 分鐘依目前時間在相鄰兩個整點之間內插（潮流每小時都在變）。
// - 方向是「流往哪裡」（和風向「從哪裡吹來」相反）。模式預報，近岸準確度有限，非航行用途。
const Cur = (() => {
  const API = "https://marine-api.open-meteo.com/v1/marine";
  const GRID = { taichung: { pad: 0.1, step: 0.1 }, west_tw: { pad: 0, step: 0.25 } };
  const REFRESH_MIN = 180;
  const SRC = "currents", LAYER = "currents";
  const DIRS = ["北", "東北", "東", "東南", "南", "西南", "西", "西北"];
  const st = { on: true, field: null, at: 0, err: "", timer: null };

  function gridFor(areaKey) {
    const [s, w, n, e] = S.cfg.ais.areas[areaKey].bbox;
    const g = GRID[areaKey] || { pad: 0, step: 0.25 };
    const snap = (x) => Math.round(x / g.step) * g.step;
    const pts = [];
    for (let y = snap(s - g.pad); y <= snap(n + g.pad) + 1e-9; y += g.step)
      for (let x = snap(w - g.pad); x <= snap(e + g.pad) + 1e-9; x += g.step) pts.push([+x.toFixed(3), +y.toFixed(3)]);
    return pts;
  }

  async function load() {
    const pts = gridFor(S.area);
    const q = new URLSearchParams({
      latitude: pts.map((p) => p[1]).join(","), longitude: pts.map((p) => p[0]).join(","),
      hourly: "ocean_current_velocity,ocean_current_direction", wind_speed_unit: "ms",
      cell_selection: "nearest", timezone: "GMT", past_hours: "1", forecast_hours: "48",
    });
    try {
      const r = await fetch(`${API}?${q}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      const arr = Array.isArray(d) ? d : [d];
      const times = arr[0].hourly.time.map((t) => Date.parse(t + "Z"));
      // 存成 u、v（向東、向北），兩個整點之間內插才不會在 0°／360° 交界亂轉
      const cells = [];
      arr.forEach((p, i) => {
        const sp = p.hourly.ocean_current_velocity, dir = p.hourly.ocean_current_direction;
        if (!sp.some((x) => x != null)) return; // 陸地
        const u = new Float32Array(times.length), v = new Float32Array(times.length);
        times.forEach((_, k) => {
          if (sp[k] == null || dir[k] == null) { u[k] = v[k] = NaN; return; }
          const rad = (dir[k] * Math.PI) / 180;
          u[k] = sp[k] * Math.sin(rad); v[k] = sp[k] * Math.cos(rad);
        });
        cells.push({ lon: pts[i][0], lat: pts[i][1], u, v });
      });
      st.field = { times, cells, area: S.area };
      st.at = Date.now(); st.err = "";
      render();
    } catch (e) {
      st.err = String(e.message || e);
    }
  }

  function render() {
    const f = st.field;
    if (!f) return; // start() 在 map load 之後才呼叫，這時已經可以加圖層
    const t = Date.now();
    let k = f.times.findIndex((x) => x > t);
    if (k <= 0) k = k === 0 ? 1 : f.times.length - 1;
    const a = Math.min(1, Math.max(0, (t - f.times[k - 1]) / (f.times[k] - f.times[k - 1])));
    const features = [];
    for (const c of f.cells) {
      const u = c.u[k - 1] * (1 - a) + c.u[k] * a, v = c.v[k - 1] * (1 - a) + c.v[k] * a;
      if (Number.isNaN(u) || Number.isNaN(v)) continue;
      const ms = Math.hypot(u, v), dir = ((Math.atan2(u, v) * 180) / Math.PI + 360) % 360;
      features.push({ type: "Feature", geometry: { type: "Point", coordinates: [c.lon, c.lat] },
        properties: { ms: +ms.toFixed(2), kn: +(ms * 1.943844).toFixed(1), dir: Math.round(dir) } });
    }
    const data = { type: "FeatureCollection", features };
    if (map.getSource(SRC)) map.getSource(SRC).setData(data);
    else map.addSource(SRC, { type: "geojson", data });
    if (map.getLayer(LAYER)) return;
    if (!map.hasImage("cur-arrow")) map.addImage("cur-arrow", arrowImage(), { sdf: true });
    // 箭頭大小：縮放（外層，MapLibre 規定 zoom 要在最外層）× 流速（內層）
    const bySpeed = (k) => ["interpolate", ["linear"], ["get", "ms"], 0, 0.6 * k, 1, 1.2 * k];
    // 箭頭放在航跡、船的下面；長度與亮度依流速（0～1 m/s 以上），流速很小只留淡淡的小箭頭
    const before = ["tracks", "vessels-still"].find((id) => map.getLayer(id));
    map.addLayer({
      id: LAYER, type: "symbol", source: SRC,
      layout: {
        "icon-image": "cur-arrow", "icon-rotate": ["get", "dir"], "icon-rotation-alignment": "map",
        "icon-allow-overlap": true, "icon-ignore-placement": true,
        "icon-size": ["interpolate", ["linear"], ["zoom"], 8, bySpeed(0.6), 12, bySpeed(1)],
        visibility: st.on ? "visible" : "none",
      },
      paint: {
        "icon-color": ["interpolate", ["linear"], ["get", "ms"], 0, "#4e8f5a", 0.5, "#5fd17a", 1, "#c3ffd0"],
        "icon-opacity": ["interpolate", ["linear"], ["get", "ms"], 0, 0.6, 0.3, 0.85, 1, 1],
      },
    }, before);
  }

  // 細長的箭頭（SDF，可上色）：尖端朝上＝0°（往北），依 dir 旋轉
  function arrowImage() {
    const W = 24, H = 40, c = document.createElement("canvas");
    c.width = W; c.height = H;
    const g = c.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(W / 2 - 1.5, 12, 3, H - 14);
    g.beginPath(); g.moveTo(W / 2, 1); g.lineTo(W - 4, 15); g.lineTo(4, 15); g.closePath(); g.fill();
    return { width: W, height: H, data: g.getImageData(0, 0, W, H).data };
  }

  function tipHtml(p) {
    return `<b>海流</b><span>${p.kn} 節（${p.ms.toFixed(2)} m/s）・往${DIRS[Math.round(p.dir / 45) % 8]} ${p.dir}°` +
      `<br>Open-Meteo（MeteoFrance SMOC）模式預報，含潮流；近岸準確度有限，非航行用途</span>`;
  }

  async function tick() {
    clearTimeout(st.timer);
    if (document.hidden || !st.on) return;
    await load();
    st.timer = setTimeout(tick, (st.err ? 5 : REFRESH_MIN) * 60000);
  }
  function setVisible(on) {
    st.on = on;
    if (map.getLayer(LAYER)) map.setLayoutProperty(LAYER, "visibility", on ? "visible" : "none");
    if (!on) { clearTimeout(st.timer); return; }
    if (!st.field || st.field.area !== S.area || Date.now() - st.at > REFRESH_MIN * 60000) tick(); else render();
  }
  function start() {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { clearTimeout(st.timer); return; }
      if (st.on && Date.now() - st.at > REFRESH_MIN * 60000) tick(); else render();
    });
    setInterval(() => { if (!document.hidden && st.on) render(); }, 10 * 60000);
    tick();
  }
  function areaChanged() { if (st.on) tick(); }

  return { start, setVisible, areaChanged, tipHtml, layer: LAYER, status: () => ({ at: st.at, err: st.err, n: st.field?.cells.length || 0 }) };
})();
