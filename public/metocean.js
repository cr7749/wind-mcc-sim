// 海氣象：Open-Meteo 模式預報（不是實測），瀏覽器直接抓，每座風場取範圍中心一個點。
// 風：Forecast API（10 m 風速、陣風、100 m 風速、天氣代碼）；浪與海流：Marine API（示性波高、週期、波向、表層海流）。
// 授權 CC BY 4.0，個人非商業使用免費；一次請求帶所有風場的座標。
const Met = (() => {
  const FORECAST = "https://api.open-meteo.com/v1/forecast";
  const MARINE = "https://marine-api.open-meteo.com/v1/marine";
  const THUNDER = new Set([95, 96, 99]); // WMO 天氣代碼：雷雨
  const DIRS = ["北", "東北", "東", "東南", "南", "西南", "西", "西北"];
  const st = { at: 0, by: {}, err: "", timer: null, markers: [], flags: {}, first: true, listeners: [] };

  const cfg = () => ({ refresh_minutes: 30, wave_height_m: 2, wind_speed_ms: 15, gust_ms: 20, thunder_hours: 3, current_kn: 2, ...(S.cfg.metocean || {}) });
  const KN = 1.943844; // m/s → 節
  const dirName = (d) => (d == null ? "—" : `${DIRS[Math.round(d / 45) % 8]} ${Math.round(d)}°`);
  const num = (x, d = 1) => (x == null ? "—" : x.toFixed(d));

  function points() {
    return S.farms.features.map((f) => {
      const r = f.geometry.coordinates[0].slice(0, -1);
      const lon = r.reduce((a, c) => a + c[0], 0) / r.length, lat = r.reduce((a, c) => a + c[1], 0) / r.length;
      return { id: f.properties.id, lon: +lon.toFixed(3), lat: +lat.toFixed(3) };
    });
  }

  async function get(base, pts, params) {
    const q = new URLSearchParams({
      latitude: pts.map((p) => p.lat).join(","), longitude: pts.map((p) => p.lon).join(","),
      timezone: "Asia/Taipei", forecast_hours: "48", ...params,
    });
    const r = await fetch(`${base}?${q}`);
    if (!r.ok) throw new Error(`${new URL(base).host} HTTP ${r.status}`);
    const d = await r.json();
    return Array.isArray(d) ? d : [d];
  }

  async function refresh() {
    const pts = points();
    try {
      const [wind, sea] = await Promise.all([
        get(FORECAST, pts, {
          current: "wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code",
          hourly: "wind_speed_10m,wind_gusts_10m,wind_speed_100m,weather_code", wind_speed_unit: "ms",
        }),
        get(MARINE, pts, { current: "wave_height,wave_direction,wave_period,ocean_current_velocity,ocean_current_direction",
          hourly: "wave_height", wind_speed_unit: "ms" }),
      ]);
      pts.forEach((p, i) => {
        const w = wind[i], m = sea[i];
        st.by[p.id] = {
          lon: p.lon, lat: p.lat,
          ws: w.current.wind_speed_10m, wd: w.current.wind_direction_10m, wg: w.current.wind_gusts_10m, code: w.current.weather_code,
          hs: m.current.wave_height, tp: m.current.wave_period, wdir: m.current.wave_direction,
          cs: m.current.ocean_current_velocity, cd: m.current.ocean_current_direction,
          h: {
            t: w.hourly.time, ws: w.hourly.wind_speed_10m, wg: w.hourly.wind_gusts_10m, ws100: w.hourly.wind_speed_100m,
            code: w.hourly.weather_code, hs: m.hourly.wave_height,
          },
        };
      });
      st.at = Date.now(); st.err = "";
      checkThresholds();
      renderMarkers();
      for (const fn of st.listeners) fn();
    } catch (e) {
      st.err = String(e.message || e);
      if (st.first) addEvent("met_err", { text: `抓不到 Open-Meteo 海氣象（${st.err}），2 分鐘後自動再試` });
    }
    st.first = false;
  }

  // ---------------------------------------------------------------- 門檻警示（只看運轉中、施工中：有船在作業的風場）
  function flagsOf(m) {
    const c = cfg();
    const soon = m.h.code.slice(0, c.thunder_hours).some((x) => THUNDER.has(x)) || THUNDER.has(m.code);
    return {
      wave: m.hs != null && m.hs >= c.wave_height_m,
      wind: (m.ws != null && m.ws >= c.wind_speed_ms) || (m.wg != null && m.wg >= c.gust_ms),
      thunder: soon,
      current: m.cs != null && m.cs * KN >= c.current_kn,
    };
  }
  function checkThresholds() {
    const c = cfg();
    const active = S.farms.features.filter((f) => ["運轉中", "施工中"].includes(f.properties.status)).map((f) => f.properties.id);
    const rose = { wave: [], wind: [], thunder: [], current: [] }, cleared = [];
    for (const id of active) {
      const m = st.by[id];
      if (!m) continue;
      const now = flagsOf(m), before = st.flags[id] || {};
      for (const k of Object.keys(rose)) if (now[k] && !before[k]) rose[k].push(id);
      if (Object.values(before).some(Boolean) && !Object.values(now).some(Boolean)) cleared.push(id);
      st.flags[id] = now;
    }
    const names = (ids) => ids.map(farmName).join("、");
    if (rose.wave.length) addEvent("met_wave", { farm: rose.wave[0], text: `波高 ≥ ${c.wave_height_m} m：${names(rose.wave)}` });
    if (rose.wind.length) addEvent("met_wind", { farm: rose.wind[0], text: `風速 ≥ ${c.wind_speed_ms} m/s 或陣風 ≥ ${c.gust_ms} m/s：${names(rose.wind)}` });
    if (rose.thunder.length) addEvent("met_thunder", { farm: rose.thunder[0], text: `未來 ${c.thunder_hours} 小時模式預報有雷雨：${names(rose.thunder)}` });
    if (rose.current.length) addEvent("met_current", { farm: rose.current[0], text: `海流 ≥ ${c.current_kn} 節（模式預報，含潮流）：${names(rose.current)}` });
    if (cleared.length) addEvent("met_ok", { farm: cleared[0], text: `回到門檻以下：${names(cleared)}` });
  }

  // ---------------------------------------------------------------- 地圖標示（HTML 標記，不需要字型檔）
  function renderMarkers() {
    for (const mk of st.markers) mk.remove();
    st.markers = [];
    for (const f of S.farms.features) {
      const m = st.by[f.properties.id];
      if (!m) continue;
      const fl = flagsOf(m);
      const el = document.createElement("div");
      el.className = "met-mark" + (fl.wave || fl.wind || fl.thunder || fl.current ? " alert" : "");
      // 風向是「從哪裡吹來」，箭頭畫順風方向
      el.innerHTML =
        `<svg viewBox="0 0 12 12" style="transform:rotate(${(m.wd ?? 0) + 180}deg)"><path d="M6 1 L10 10 L6 7.5 L2 10 Z"/></svg>` +
        `<span class="${fl.wind ? "hi" : ""}">${num(m.ws)}<small>m/s</small></span>` +
        `<span class="${fl.wave ? "hi" : ""}">${num(m.hs)}<small>m</small></span>` +
        (fl.current ? `<span class="hi" title="海流超過門檻">≋${num(m.cs * KN)}<small>kn</small></span>` : "") +
        (fl.thunder ? `<span class="hi" title="模式預報雷雨">⚡</span>` : "");
      el.title = `${f.properties.name}：風 ${num(m.ws)} m/s（${dirName(m.wd)}），波高 ${num(m.hs)} m`;
      el.addEventListener("click", (e) => { e.stopPropagation(); selectFarm(f.properties.id, false); showTip(f.properties, el); });
      const prio = { 運轉中: 0, 施工中: 1, 開發中: 2, 規劃中: 3, 暫停開發: 4 }[f.properties.status] ?? 5;
      const mk = new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([m.lon, m.lat]).addTo(map);
      mk.prio = prio;
      st.markers.push(mk);
    }
    st.markers.sort((a, b) => a.prio - b.prio);
    if (!st.hooked) { map.on("moveend", declutter); st.hooked = true; }
    declutter();
  }
  // 互相重疊的標記只留優先的（運轉中＞施工中＞開發中＞規劃中＞暫停開發），拉近就會出現
  function declutter() {
    const shown = [];
    for (const mk of st.markers) {
      const el = mk.getElement();
      if (st.visible === false) { el.style.display = "none"; continue; }
      el.style.display = "";
      const r = el.getBoundingClientRect();
      const hit = shown.some((q) => r.left < q.right + 4 && r.right + 4 > q.left && r.top < q.bottom + 2 && r.bottom + 2 > q.top);
      if (hit) el.style.display = "none"; else shown.push(r);
    }
  }
  function showTip(p, el) {
    const tip = $("#tooltip"), r = el.getBoundingClientRect();
    tip.innerHTML = farmTip(p);
    tip.hidden = false;
    tip.style.left = Math.max(12, Math.min(r.left, window.innerWidth - tip.offsetWidth - 12)) + "px";
    tip.style.top = Math.min(r.bottom + 6, window.innerHeight - tip.offsetHeight - 12) + "px";
  }
  function setVisible(on) {
    st.visible = on;
    declutter();
  }

  // ---------------------------------------------------------------- 提示框內容：現況＋48 小時走勢
  // 兩個量單位不同，各畫一張小圖（不共用 y 軸）；虛線是門檻
  function spark(vals, thr, unit, label) {
    const W = 220, H = 34, P = 2;
    const v = vals.map((x) => (x == null ? null : x));
    const ok = v.filter((x) => x != null);
    if (!ok.length) return "";
    const max = Math.max(...ok, thr) * 1.1, n = v.length;
    const x = (i) => P + (i * (W - 2 * P)) / (n - 1), y = (val) => H - P - (val / max) * (H - 2 * P);
    let d = "", pen = false;
    v.forEach((val, i) => { if (val == null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(val).toFixed(1)}`; pen = true; });
    const peak = Math.max(...ok);
    return `<div class="met-spark"><div><span>${label}</span><span>最高 ${num(peak)} ${unit}</span></div>
      <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${label}未來 48 小時，最高 ${num(peak)} ${unit}，門檻 ${thr} ${unit}">
        <line x1="0" x2="${W}" y1="${y(thr)}" y2="${y(thr)}" class="thr"/><path d="${d}" class="ln"/></svg></div>`;
  }
  function tipHtml(id) {
    const m = st.by[id];
    if (!m) return st.err ? `<br><span class="met-src">海氣象：暫時抓不到（${esc(st.err)}）</span>` : "";
    const c = cfg(), fl = flagsOf(m);
    const thunderHrs = m.h.code.map((x, i) => (THUNDER.has(x) ? i : -1)).filter((i) => i >= 0);
    return `<div class="met-tip">
      <div>風 <strong>${num(m.ws)}</strong> m/s（陣風 ${num(m.wg)}，100 m 高 ${num(m.h.ws100[0])}）・${dirName(m.wd)}${fl.wind ? ` <em>⚠ 超過門檻</em>` : ""}</div>
      <div>浪 <strong>${num(m.hs)}</strong> m・週期 ${num(m.tp)} s・來自${dirName(m.wdir)}${fl.wave ? ` <em>⚠ ≥ ${c.wave_height_m} m</em>` : ""}</div>
      <div>海流 ${m.cs == null ? "—" : `<strong>${num(m.cs * KN)}</strong> 節（${num(m.cs, 2)} m/s）・往${dirName(m.cd)}`}<small>（含潮流）</small>${fl.current ? ` <em>⚠ ≥ ${c.current_kn} 節</em>` : ""}</div>
      <div>雷雨：${thunderHrs.length ? `<em>⚡ ${thunderHrs[0] === 0 ? "現在" : thunderHrs[0] + " 小時後"}起模式預報有雷雨</em>` : "未來 48 小時模式預報沒有"}</div>
      ${spark(m.h.ws100, c.wind_speed_ms, "m/s", "100 m 風速")}
      ${spark(m.h.hs, c.wave_height_m, "m", "波高")}
      <span class="met-src">模式預報・${fmtTime(st.at)} 更新</span></div>`;
  }

  // 網頁開著（前景）時每 refresh_minutes 分鐘更新；切到背景或關掉就停，回到前景馬上更新一次再重新計時。
  // Open-Meteo 每個座標算 1 次呼叫：23 座風場 × 2 個 API＝每次 46 次，10 分鐘一次全天開著約 6,600 次（免費上限每天 1 萬）。
  async function tick() {
    clearTimeout(st.timer);
    if (document.hidden) return;
    await refresh();
    st.timer = setTimeout(tick, (st.err ? 2 : cfg().refresh_minutes) * 60000); // 失敗（例如 429）2 分鐘後再試
  }
  function start() {
    tick();
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) clearTimeout(st.timer);
      else if (Date.now() - st.at > 60000) tick(); // 一分鐘內來回切換不重抓
      else st.timer = setTimeout(tick, Math.max(0, cfg().refresh_minutes * 60000 - (Date.now() - st.at)));
    });
  }

  // 給電力流向用：逐時預報（t 為台灣時間、ws100 為 100 m 風速），以及更新時通知
  const series = (id) => st.by[id]?.h || null;
  const onUpdate = (fn) => st.listeners.push(fn);
  const at = (id) => st.by[id] || null; // 目前值（3D 檢視用風向）

  return { start, tipHtml, setVisible, series, onUpdate, at, dirName };
})();
