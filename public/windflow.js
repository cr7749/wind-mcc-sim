// 風場流線動畫（類似 windy）：Open-Meteo 10 m 風的規則網格，瀏覽器直接抓。
// - 網格：依訂閱範圍外擴（台中外海 0.25°、台灣西部 0.5°，各約 80 點），每 3 小時抓一次（模式是逐時資料，一次就拿到 48 小時），
//   一次拿前 1 小時到未來 48 小時，依目前時間在相鄰兩個整點之間內插。
// - 底色：風速（單一色相，越快越亮），用 MapLibre image source 貼在底圖上。
// - 流線：畫在地圖上方的 canvas，粒子依雙線性內插的風向風速移動並留下漸淡的尾巴。
// - 拖動地圖時暫停；網頁在背景時不抓也不畫。模式預報，非實測。
const Flow = (() => {
  const API = "https://api.open-meteo.com/v1/forecast";
  const GRID = {
    taichung: { pad: 0.75, step: 0.25 },
    west_tw: { pad: 0.5, step: 0.5 },
  };
  const MAX_MS = 20; // 色階上限
  const REFRESH_MIN = 180;
  const st = { on: true, field: null, at: 0, timer: null, raf: 0, parts: [], moving: false, canvas: null, ctx: null, err: "" };

  // ---------------------------------------------------------------- 資料
  function gridFor(areaKey) {
    const [s, w, n, e] = S.cfg.ais.areas[areaKey].bbox;
    const g = GRID[areaKey] || { pad: 0.5, step: 0.5 };
    const snap = (x) => Math.round(x / g.step) * g.step;
    const lat0 = snap(s - g.pad), lat1 = snap(n + g.pad), lon0 = snap(w - g.pad), lon1 = snap(e + g.pad);
    const lats = [], lons = [];
    for (let y = lat0; y <= lat1 + 1e-9; y += g.step) lats.push(+y.toFixed(3));
    for (let x = lon0; x <= lon1 + 1e-9; x += g.step) lons.push(+x.toFixed(3));
    return { lats, lons };
  }

  async function load() {
    const { lats, lons } = gridFor(S.area);
    const la = [], lo = [];
    for (const y of lats) for (const x of lons) { la.push(y); lo.push(x); }
    const q = new URLSearchParams({
      latitude: la.join(","), longitude: lo.join(","), hourly: "wind_speed_10m,wind_direction_10m",
      wind_speed_unit: "ms", timezone: "GMT", past_hours: "1", forecast_hours: "48",
    });
    try {
      const r = await fetch(`${API}?${q}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      const pts = Array.isArray(d) ? d : [d];
      const times = pts[0].hourly.time.map((t) => Date.parse(t + "Z"));
      // u、v（向東、向北的分量）：風向是「從哪裡吹來」
      const frames = times.map((_, k) => {
        const u = new Float32Array(pts.length), v = new Float32Array(pts.length);
        pts.forEach((p, i) => {
          const sp = p.hourly.wind_speed_10m[k], dir = p.hourly.wind_direction_10m[k];
          if (sp == null || dir == null) { u[i] = v[i] = NaN; return; }
          const rad = (dir * Math.PI) / 180;
          u[i] = -sp * Math.sin(rad); v[i] = -sp * Math.cos(rad);
        });
        return { u, v };
      });
      st.field = { lats, lons, times, frames, area: S.area };
      st.at = Date.now(); st.err = "";
      drawBackground();
      reset();
    } catch (e) {
      st.err = String(e.message || e);
    }
  }

  // 目前時間在兩個整點之間的權重
  function frameNow() {
    const f = st.field, t = Date.now();
    let k = f.times.findIndex((x) => x > t);
    if (k <= 0) k = k === 0 ? 1 : f.times.length - 1;
    const a = Math.min(1, Math.max(0, (t - f.times[k - 1]) / (f.times[k] - f.times[k - 1])));
    return { A: f.frames[k - 1], B: f.frames[k], a };
  }

  // 雙線性內插；回傳 [u, v] 或 null（網格外或缺值）
  function sample(lon, lat, fr) {
    const f = st.field, { lats, lons } = f;
    const dy = lats[1] - lats[0], dx = lons[1] - lons[0];
    const gy = (lat - lats[0]) / dy, gx = (lon - lons[0]) / dx;
    if (gx < 0 || gy < 0 || gx > lons.length - 1 || gy > lats.length - 1) return null;
    const x0 = Math.min(Math.floor(gx), lons.length - 2), y0 = Math.min(Math.floor(gy), lats.length - 2);
    const tx = gx - x0, ty = gy - y0, W = lons.length;
    const i00 = y0 * W + x0, i10 = i00 + 1, i01 = i00 + W, i11 = i01 + 1;
    const bl = (arr) => (arr[i00] * (1 - tx) + arr[i10] * tx) * (1 - ty) + (arr[i01] * (1 - tx) + arr[i11] * tx) * ty;
    const u = bl(fr.A.u) * (1 - fr.a) + bl(fr.B.u) * fr.a, v = bl(fr.A.v) * (1 - fr.a) + bl(fr.B.v) * fr.a;
    return Number.isNaN(u) || Number.isNaN(v) ? null : [u, v];
  }

  // 色階：單一藍色系，風速越快越亮（0 透明 → 20 m/s 近白）
  function ramp(sp) {
    const t = Math.min(1, sp / MAX_MS);
    const c0 = [40, 90, 150], c1 = [200, 235, 255];
    return [0, 1, 2].map((i) => Math.round(c0[i] + (c1[i] - c0[i]) * t));
  }

  // ---------------------------------------------------------------- 風速底色
  function drawBackground() {
    const f = st.field;
    if (!f || !map.getSource) return;
    const W = 160, H = 160, cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const g = cv.getContext("2d"), img = g.createImageData(W, H), fr = frameNow();
    const w = f.lons[0], e = f.lons[f.lons.length - 1], s = f.lats[0], n = f.lats[f.lats.length - 1];
    const my = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
    const yN = my(n), yS = my(s);
    for (let r = 0; r < H; r++) {
      const lat = (Math.atan(Math.exp(yN + ((yS - yN) * (r + 0.5)) / H)) * 360) / Math.PI - 90; // 依麥卡托取樣，貼圖才不會變形
      for (let c = 0; c < W; c++) {
        const lon = w + ((e - w) * (c + 0.5)) / W, uv = sample(lon, lat, fr), o = (r * W + c) * 4;
        if (!uv) continue;
        const sp = Math.hypot(uv[0], uv[1]), [R, G, B] = ramp(sp);
        img.data[o] = R; img.data[o + 1] = G; img.data[o + 2] = B; img.data[o + 3] = Math.round(40 + 150 * Math.min(1, sp / MAX_MS));
      }
    }
    g.putImageData(img, 0, 0);
    const spec = { url: cv.toDataURL(), coordinates: [[w, n], [e, n], [e, s], [w, s]] };
    if (map.getSource("flow-bg")) map.getSource("flow-bg").updateImage(spec);
    else {
      map.addSource("flow-bg", { type: "image", ...spec });
      map.addLayer({ id: "flow-bg", type: "raster", source: "flow-bg", paint: { "raster-opacity": 0.55, "raster-fade-duration": 0 },
        layout: { visibility: st.on ? "visible" : "none" } }, "lanes-fill");
    }
  }

  // ---------------------------------------------------------------- 流線
  function ensureCanvas() {
    if (st.canvas) return;
    const c = document.createElement("canvas");
    c.className = "flow-canvas";
    map.getCanvasContainer().insertBefore(c, map.getCanvas().nextSibling);
    st.canvas = c; st.ctx = c.getContext("2d");
  }
  function size() {
    const mc = map.getCanvas(), dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = mc.clientWidth, h = mc.clientHeight;
    st.canvas.style.width = w + "px"; st.canvas.style.height = h + "px";
    st.canvas.width = Math.round(w * dpr); st.canvas.height = Math.round(h * dpr);
    st.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    st.w = w; st.h = h;
  }
  const spawn = (p) => { p.x = Math.random() * st.w; p.y = Math.random() * st.h; p.age = Math.floor(Math.random() * 80); p.life = 60 + Math.random() * 60; return p; };
  function reset() {
    if (!st.field || !st.on) return;
    ensureCanvas(); size();
    // 粒子數依畫面面積（約每 1,000 平方像素一顆），不是依風速；風速只影響移動速度、尾巴長短與亮度
    const n = Math.min(MOBILE.matches ? 350 : 900, Math.round((st.w * st.h) / (MOBILE.matches ? 1100 : 1000)));
    st.parts = Array.from({ length: n }, () => spawn({}));
    st.ctx.clearRect(0, 0, st.w, st.h);
    st.canvas.style.display = "";
    if (!st.raf) st.raf = requestAnimationFrame(frame);
  }

  let last = 0;
  function frame(ts) {
    st.raf = 0;
    if (!st.on || st.moving || document.hidden || !st.field) return;
    st.raf = requestAnimationFrame(frame);
    if (MOBILE.matches && ts - last < 32) return; // 手機約 30 fps
    last = ts;
    const ctx = st.ctx, fr = frameNow();
    // 尾巴漸淡
    ctx.globalCompositeOperation = "destination-in";
    ctx.fillStyle = "rgba(0,0,0,0.84)";
    ctx.fillRect(0, 0, st.w, st.h);
    ctx.globalCompositeOperation = "source-over";
    ctx.lineWidth = 1;
    const buckets = Array.from({ length: 6 }, () => []);
    const K = 0.075 * Math.pow(1.35, map.getZoom() - 8); // m/s → 每格畫面位移（縮放越大走越快，看起來速度一致）
    for (const p of st.parts) {
      if (++p.age > p.life) { spawn(p); p.age = 0; continue; }
      const ll = map.unproject([p.x, p.y]), uv = sample(ll.lng, ll.lat, fr);
      if (!uv) { spawn(p); p.age = 0; continue; }
      const nx = p.x + uv[0] * K, ny = p.y - uv[1] * K;
      const sp = Math.hypot(uv[0], uv[1]);
      buckets[Math.min(5, Math.floor((sp / MAX_MS) * 6))].push(p.x, p.y, nx, ny);
      p.x = nx; p.y = ny;
      if (nx < 0 || ny < 0 || nx > st.w || ny > st.h) { spawn(p); p.age = 0; }
    }
    buckets.forEach((seg, b) => {
      if (!seg.length) return;
      const [R, G, B] = ramp(((b + 0.5) / 6) * MAX_MS);
      ctx.strokeStyle = `rgba(${Math.min(255, R + 40)},${Math.min(255, G + 20)},${B},${0.4 + b * 0.07})`;
      ctx.beginPath();
      for (let i = 0; i < seg.length; i += 4) { ctx.moveTo(seg[i], seg[i + 1]); ctx.lineTo(seg[i + 2], seg[i + 3]); }
      ctx.stroke();
    });
  }

  // ---------------------------------------------------------------- 排程與開關
  async function tick() {
    clearTimeout(st.timer);
    if (document.hidden || !st.on) return;
    await load();
    st.timer = setTimeout(tick, (st.err ? 5 : REFRESH_MIN) * 60000); // 失敗（例如 429 次數超過）5 分鐘後再試
  }
  function setVisible(on) {
    st.on = on;
    if (map.getLayer("flow-bg")) map.setLayoutProperty("flow-bg", "visibility", on ? "visible" : "none");
    if (st.canvas) st.canvas.style.display = on ? "" : "none";
    if (!on) { cancelAnimationFrame(st.raf); st.raf = 0; clearTimeout(st.timer); return; }
    if (!st.field || st.field.area !== S.area || Date.now() - st.at > REFRESH_MIN * 60000) tick(); else reset();
  }
  function start() {
    map.on("movestart", () => { st.moving = true; if (st.canvas) st.canvas.style.display = "none"; });
    map.on("moveend", () => { st.moving = false; reset(); });
    map.on("resize", () => { if (st.canvas) reset(); });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { clearTimeout(st.timer); return; }
      if (Date.now() - st.at > REFRESH_MIN * 60000) tick(); else reset();
    });
    // 每 10 分鐘依新的時間重畫一次底色（兩個整點之間內插）
    setInterval(() => { if (!document.hidden && st.on && st.field) drawBackground(); }, 10 * 60000);
    tick();
  }
  function areaChanged() { if (st.on) tick(); }

  return { start, setVisible, areaChanged, status: () => ({ at: st.at, err: st.err, n: st.parts.length }) };
})();
