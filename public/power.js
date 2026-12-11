// 電力流向：風場 → 輸出海纜 → 上岸點 → 併網點，線越粗、脈搏越密越亮＝發電量越大。
// 發電量優先用台電「各機組發電量即時資訊」：本機版由伺服器代抓（/api/taipower-wind，約 10 分鐘新）；
// GitHub Pages 沒有這個路徑，改讀排程每 30 分鐘抓到 data 分支的檔案（.github/workflows/taipower.yml）。
// 沒有的風場用 Open-Meteo 100 m 風速 × 各機型功率曲線推估（非實測）。
// 功率曲線：P = ½ρAC_pv³，最高到額定功率，切入以下、切出以上為 0；A 由各機型轉子直徑算，所以不同機型（比功率不同）
// 在中等風速下差很多。風速從 100 m 依輪轂高度以 1/9 次方修正，再對 ±3.5%×k 的風速分散取平均（亂流、尾流、場內差異），
// 最後扣 8% 損失（尾流、電氣）。係數用 2026-12-10 一個時間點和台電即時值粗略比對過，只能看大概。
const Power = (() => {
  const RHO = 1.225, CP = 0.45, SHEAR = 0.11, SPREAD = 0.035, LOSS = 0.08;
  // 依序試：本機代抓 → data 分支排程檔；stale＝資料時間超過幾分鐘就不用、改推估
  const TP_SOURCES = [
    { url: "api/taipower-wind", stale: 40, label: "本機代抓" },
    { url: "https://raw.githubusercontent.com/cr7749/wind-mcc-sim/data/taipower_wind.json", stale: 75, label: "排程每 30 分鐘抓", bust: true },
  ];
  const TP_REFRESH_MIN = 5;
  const COLOR = "#ffe08a";
  const BASIS = {
    official: "官方資料",
    landing: "推估（輸出海纜上岸處最近的併網點）",
    public: "公開資料（非官方文件）",
    estimate: "推估（未查證）",
  };
  const st = { power: null, grid: null, farms: {}, rt: null, rtErr: "", rtAt: 0, rtSrc: null, noLocal: false, now: {}, on: true, raf: 0, canvas: null, ctx: null, routes: [], gridPts: [] };

  const num = (x, d = 0) => (x == null || Number.isNaN(x) ? "—" : x.toLocaleString("zh-TW", { maximumFractionDigits: d, minimumFractionDigits: d }));
  const unitName = (s) => s.replace(/[（(].*?[)）]/g, "").trim();
  const gridName = (id) => st.grid?.features.find((f) => f.properties.kind === "grid_point" && f.properties.id === id)?.properties.name || id;
  const farmProp = (id) => S.farms.features.find((f) => f.properties.id === id)?.properties;

  // ---------------------------------------------------------------- 功率曲線
  function turbineKw(m, v100) {
    const v = v100 * Math.pow(m.hub_m / 100, SHEAR);
    const A = Math.PI * (m.rotor_m / 2) ** 2;
    let s = 0, w = 0;
    for (let k = -4; k <= 4; k++) {
      const g = Math.exp(-0.5 * (k / 2) ** 2), vv = v * (1 + SPREAD * k);
      s += g * (vv < m.cut_in || vv >= m.cut_out ? 0 : Math.min(m.rated_kw, (0.5 * RHO * A * CP * vv ** 3) / 1000));
      w += g;
    }
    return s / w;
  }
  // 台數 × 型錄額定 和登記裝置容量常有 1–3% 落差（例如彰芳、西島每台登記 9.6 MW；大彰化東南 75 台 605.2 MW），
  // 以登記容量（台電、能源署）為準，整條功率曲線等比例調整
  function nameplateMw(fid) {
    const c = st.power.farms[fid];
    return c.units.reduce((s, [m, n]) => s + n * st.power.models[m].rated_kw, 0) / 1000;
  }
  function capScale(fid) {
    const cap = farmProp(fid)?.capacity_mw, np = nameplateMw(fid);
    return cap && np ? cap / np : 1;
  }
  function estimate(fid, v100) {
    const c = st.power.farms[fid];
    if (!c || v100 == null) return null;
    let kw = 0;
    for (const [model, n] of c.units) kw += n * turbineKw(st.power.models[model], v100);
    const cap = farmProp(fid)?.capacity_mw;
    return Math.min((kw / 1000) * capScale(fid) * (1 - LOSS), cap || Infinity);
  }

  // 100 m 風速：Met 的逐時預報（第 0 筆是目前這個整點），在相鄰兩小時之間內插
  function windNow(fid) {
    const h = Met.series(fid);
    if (!h) return null;
    const t0 = Date.parse(h.t[0] + ":00+08:00"), a = Math.min(1, Math.max(0, (Date.now() - t0) / 3600000));
    const v0 = h.ws100[0], v1 = h.ws100[1] ?? v0;
    return v0 == null ? null : v0 * (1 - a) + (v1 ?? v0) * a;
  }

  // ---------------------------------------------------------------- 台電即時
  function realMw(fid) {
    const c = st.power.farms[fid], rt = st.rt;
    if (!rt || !c.taipower?.length) return null;
    if (rtAge() > st.rtSrc.stale) return null;
    let mw = 0, found = false;
    const notes = [];
    for (const name of c.taipower) {
      const u = rt.units.find((x) => unitName(x.name) === name);
      if (!u) continue;
      found = true;
      mw += parseFloat(u.mw) || 0;
      if (u.note) notes.push(`${unitName(u.name)}：${u.note}`);
    }
    if (!found) return null;
    // 彰芳、西島在台電表上合併成「芳一風、芳二風」，依風機數拆開
    if (c.taipower_share_with) {
      const n = (id) => st.power.farms[id].units.reduce((a, [, k]) => a + k, 0);
      mw *= n(fid) / (n(fid) + n(c.taipower_share_with));
    }
    return { mw, notes };
  }
  const rtAge = () => (st.rt ? (Date.now() - Date.parse(st.rt.time + "+08:00")) / 60000 : Infinity);
  async function loadTaipower() {
    const errs = [];
    for (const src of TP_SOURCES) {
      if (src === TP_SOURCES[0] && st.noLocal) continue;
      try {
        const url = src.bust ? `${src.url}?t=${Math.floor(Date.now() / 300000)}` : src.url;
        const r = await fetch(url, { cache: "no-store" });
        if (r.status === 404 && src === TP_SOURCES[0]) { st.noLocal = true; continue; } // GitHub Pages：沒有本機代抓
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
        if (!d.time || !Array.isArray(d.units)) throw new Error("格式不對");
        st.rt = d; st.rtSrc = src; st.rtAt = st.checkedAt = Date.now();
        st.rtErr = rtAge() > src.stale ? `台電資料 ${d.time.slice(11, 16)} 已超過 ${src.stale} 分鐘沒更新，改用推估` : "";
        update();
        renderStatus();
        return;
      } catch (e) {
        errs.push(`${src.label}：${e.message || e}`);
      }
    }
    st.rtErr = `抓不到台電即時資料（${errs.join("；")}），改用推估`;
    update();
    st.checkedAt = Date.now();
    renderStatus();
  }
  // 頂部狀態列：台電資料時間是今天（台灣時間）＝綠燈，不是今天或抓不到＝黃燈；滑過（手機點一下）看最後更新時間
  function renderStatus() {
    const el = document.getElementById("power-status");
    if (!el) return;
    const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    const t = st.rt?.time;
    const fresh = !!t && t.slice(0, 10) === today;
    el.dataset.state = fresh ? "good" : "warning";
    document.getElementById("power-text").textContent = fresh ? `今日已更新 ${t.slice(11, 16)}` : t ? "今日未更新" : "尚無資料";
    const rows = Object.values(st.now).filter((n) => n.src === "taipower");
    const total = rows.reduce((a, n) => a + n.mw, 0);
    el.title = [
      "台電即時發電量（各機組發電量即時資訊）",
      `最後更新：${t ? t.replace("T", " ").slice(0, 16) + "（台電資料時間）" : "—"}`,
      st.rtSrc ? `來源：${st.rtSrc.label}` : "",
      rows.length ? `離岸風電 ${rows.length} 座合計 ${num(total, 1)} MW` : "",
      st.checkedAt ? `最後檢查：${new Date(st.checkedAt + 8 * 3600e3).toISOString().slice(11, 19)}` : "",
      st.rtErr || "",
    ].filter(Boolean).join("\n");
  }

  // ---------------------------------------------------------------- 目前發電量（每分鐘、或海氣象／台電更新時重算）
  function update() {
    if (!st.power) return;
    const now = {};
    for (const fid of Object.keys(st.power.farms)) {
      const c = st.power.farms[fid], v = windNow(fid), est = estimate(fid, v), real = realMw(fid);
      const online = c.online !== false;
      const mw = real ? real.mw : online ? est : 0;
      now[fid] = { mw: mw ?? 0, est, real, v100: v, src: real ? "taipower" : online && est != null ? "estimate" : "none", online };
    }
    st.now = now;
    const feats = st.grid.features.map((f) => {
      const p = f.properties;
      if (p.kind === "route") return { ...f, properties: { ...p, mw: (now[p.farm_id]?.mw || 0) * (p.share ?? 1) } };
      if (p.kind === "grid_point") {
        const mw = st.routes.filter((r) => r.grid === p.id).reduce((a, r) => a + (now[r.farm_id]?.mw || 0) * r.share, 0);
        return { ...f, properties: { ...p, mw } };
      }
      return f;
    });
    map.getSource("grid")?.setData({ type: "FeatureCollection", features: feats });
  }

  // ---------------------------------------------------------------- 脈搏動畫（畫在地圖上方的 canvas，每一幀重新投影，拖動地圖時照畫）
  function ensureCanvas() {
    if (st.canvas) return;
    const c = document.createElement("canvas");
    c.className = "flow-canvas";
    map.getCanvasContainer().appendChild(c);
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
  // 沿折線取距離 s 處的點
  function along(pts, cum, s) {
    let i = 1;
    while (i < cum.length - 1 && cum[i] < s) i++;
    const seg = cum[i] - cum[i - 1] || 1, t = Math.max(0, Math.min(1, (s - cum[i - 1]) / seg));
    return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
  }
  let last = 0;
  // 脈搏：線本身是實線，一段一段「鼓起來」的亮帶沿線往併網點跑（前緣陡、尾巴長），併網點有一圈圈擴散的波紋。
  // 發電量越大：脈搏越密、鼓得越粗越亮。
  const SPEED = 70;   // 畫面上每秒幾個像素
  const PULSE = 90;   // 一次脈搏的長度（px）：前緣 30%、尾巴 70%
  const STEP = 3;   // 取樣間距（px）
  function bulge(d) { // d：離脈搏前緣的距離（px，往後為正）→ 0..1
    const f = PULSE * 0.3, t = PULSE * 0.7;
    if (d < -f || d > t) return 0;
    const x = d < 0 ? -d / f : d / t;
    return Math.cos((x * Math.PI) / 2) ** 2;
  }
  function frame(ts) {
    st.raf = 0;
    if (!st.on || document.hidden) return;
    st.raf = requestAnimationFrame(frame);
    if (MOBILE.matches && ts - last < 32) return;
    last = ts;
    const ctx = st.ctx;
    ctx.clearRect(0, 0, st.w, st.h);
    ctx.lineCap = "round";
    const sec = ts / 1000;
    for (const r of st.routes) {
      const mw = (st.now[r.farm_id]?.mw || 0) * r.share;
      if (mw < 1) continue;
      const pts = r.coords.map((c) => { const p = map.project(c); return [p.x, p.y]; });
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
      const L = cum[cum.length - 1];
      if (L < 8) continue;
      // 脈搏間距依發電量：100 MW 約每 640 px 一下，600 MW 約每 260 px 一下
      const gap = Math.max(220, 1170 / Math.sqrt(mw / 30));
      const base = Math.min(4, 0.8 + mw / 250), amp = Math.min(3.5, 1.2 + mw / 250);
      const head = (sec * SPEED + r.offset) % gap;
      for (let s0 = head - gap; s0 < L + PULSE; s0 += gap) {
        const lo = Math.max(0, s0 - PULSE * 0.7), hi = Math.min(L, s0 + PULSE * 0.3);
        if (hi <= lo) continue;
        let prev = along(pts, cum, lo);
        for (let s = lo + STEP; s <= hi + 0.01; s += STEP) {
          const q = along(pts, cum, Math.min(s, hi)), k = bulge(s0 - (s - STEP / 2));
          if (k > 0.02) {
            // 外暈＋亮芯
            ctx.strokeStyle = `rgba(255,224,138,${0.12 * k})`;
            ctx.lineWidth = base + amp * k * 2.2;
            ctx.beginPath(); ctx.moveTo(prev[0], prev[1]); ctx.lineTo(q[0], q[1]); ctx.stroke();
            ctx.strokeStyle = `rgba(255,${Math.round(224 + 22 * k)},${Math.round(138 + 76 * k)},${0.2 + 0.7 * k})`;
            ctx.lineWidth = base + amp * k;
            ctx.beginPath(); ctx.moveTo(prev[0], prev[1]); ctx.lineTo(q[0], q[1]); ctx.stroke();
          }
          prev = q;
        }
      }
    }
    // 併網點的波紋：有接入發電才有，越大越快
    for (const g of st.gridPts) {
      const mw = st.routes.filter((r) => r.grid === g.id).reduce((a, r) => a + (st.now[r.farm_id]?.mw || 0) * r.share, 0);
      if (mw < 1) continue;
      const p = map.project(g.coord), period = Math.max(1.2, 2.6 - mw / 800);
      // 從併網點圓點的邊緣往外擴（半徑和 grid-points 圖層同一個公式）
      const z = Math.max(7, Math.min(11, map.getZoom())), f = (z - 7) / 4, sq = Math.sqrt(mw);
      const r0 = (2.5 + sq / 7) * (1 - f) + (4 + sq / 3.5) * f + 1.5;
      for (let j = 0; j < 2; j++) {
        const t = ((sec + g.offset) / period + j / 2) % 1;
        ctx.strokeStyle = `rgba(255,236,180,${0.5 * (1 - t) ** 1.5})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(p.x, p.y, r0 + t * 20, 0, Math.PI * 2); ctx.stroke();
      }
    }
  }
  function play() {
    if (!st.on || !st.canvas) return;
    size();
    if (!st.raf) st.raf = requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- 提示框
  function spark(fid) {
    const h = Met.series(fid), cap = farmProp(fid)?.capacity_mw;
    if (!h || !cap) return "";
    const v = h.ws100.map((x) => estimate(fid, x));
    const W = 220, H = 34, P = 2, n = v.length;
    const x = (i) => P + (i * (W - 2 * P)) / (n - 1), y = (val) => H - P - (val / cap) * (H - 2 * P);
    let d = "";
    v.forEach((val, i) => { if (val != null) d += `${d ? "L" : "M"}${x(i).toFixed(1)},${y(val).toFixed(1)}`; });
    const ok = v.filter((a) => a != null);
    if (!ok.length) return "";
    const avg = ok.reduce((a, b) => a + b, 0) / ok.length;
    return `<div class="met-spark"><div><span>推估發電量・未來 48 小時</span><span>平均 ${num(avg)} MW</span></div>
      <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="未來 48 小時推估發電量，平均 ${num(avg)} MW，虛線為裝置容量 ${cap} MW">
        <line x1="0" x2="${W}" y1="${y(cap)}" y2="${y(cap)}" class="thr cap"/><path d="${d}" class="ln pw"/></svg></div>`;
  }
  function farmHtml(fid) {
    if (!st.power?.farms[fid]) return "";
    const c = st.power.farms[fid], n = st.now[fid] || {}, cap = farmProp(fid)?.capacity_mw;
    const models = c.units.map(([m, k]) => {
      const s = st.power.models[m];
      return `${k} × ${esc(m)}（${num(s.rated_kw / 1000, s.rated_kw % 1000 ? 1 : 0)} MW、轉子 ${s.rotor_m} m）`;
    }).join("<br>");
    const np = nameplateMw(fid), adj = cap && Math.abs(cap / np - 1) > 0.002
      ? `<br><small>台數 × 額定 ${num(np, 1)} MW，登記容量 ${num(cap, 1)} MW</small>` : "";
    const pct = (mw) => (cap ? `（${num((mw / cap) * 100)}%）` : "");
    let line;
    if (n.src === "taipower") {
      line = `發電 <strong>${num(n.mw, 1)}</strong> MW${pct(n.mw)}・台電 ${esc(st.rt.time.slice(11, 16))}（${num(rtAge())} 分鐘前，${esc(st.rtSrc.label)}）` +
        (n.est != null ? `<br><small>同時間推估 ${num(n.est)} MW</small>` : "") +
        (n.real.notes.length ? `<br><em>${esc(n.real.notes.join("；"))}</em>` : "");
    } else if (n.src === "estimate") {
      line = `發電 <strong>${num(n.mw)}</strong> MW${pct(n.mw)}・<em>推估</em>（100 m 風速 ${num(n.v100, 1)} m/s）`;
    } else if (!n.online) {
      line = `施工中，尚未發電` + (n.est != null ? `<br><small>完工後依目前風速推估約 ${num(n.est)} MW</small>` : "");
    } else line = "發電：等海氣象資料";
    const g = st.grid.features.find((f) => f.properties.kind === "grid_point" && f.properties.id === c.grid)?.properties;
    return `<div class="met-tip pw-tip">
      <div>${line}</div>
      <div>機型：${models}${adj}</div>
      <div>併網點：${esc(g?.name || c.grid)}${c.grid_also ? `（${Math.round((c.grid_share || 1) * 100)}%）、` + c.grid_also.map((x) => `${esc(gridName(x.grid))}（${Math.round(x.share * 100)}%${x.basis && x.basis !== c.grid_basis ? "，" + (BASIS[x.basis] || "") : ""}）`).join("、") : ""}・${BASIS[c.grid_basis] || ""}</div>
      ${spark(fid)}
      ${st.rtErr ? `<span class="met-src">${esc(st.rtErr)}</span>` : ""}</div>`;
  }
  function gridTip(p) {
    const from = st.routes.filter((r) => r.grid === p.id);
    const rows = from.map((r) => {
      const n = st.now[r.farm_id] || {};
      return `${esc(farmProp(r.farm_id)?.name || r.farm_id)} ${n.src === "none" ? "施工中" : num((n.mw || 0) * r.share) + " MW" + (r.share < 1 ? `（${Math.round(r.share * 100)}%）` : "") + (n.src === "estimate" ? "（推估）" : "")}`;
    });
    return `<b>${esc(p.name)}</b><span>併網點・${esc(p.address)}` +
      (rows.length ? `<br>接入風場：${rows.join("、")}<br>合計約 <strong>${num(p.mw)}</strong> MW` : "<br>目前沒有已知接入的離岸風場") +
      (/^推估/.test(p.coord_basis || "") ? "<br><em>座標為推估</em>" : "") + `</span>`;
  }
  function routeTip(p) {
    const n = st.now[p.farm_id] || {};
    const via = { export_cable: "沿輸出海纜", cable_corridor: "沿海纜廊道", straight: "直線示意（沒有海纜資料）" }[p.route_basis];
    const from = { satellite: "海上變電站（衛星影像偵測）", export_end: "海上變電站（輸出海纜端點）", schematic: "海上變電站（業者附圖）",
      no_oss: "沒有海上變電站，從風機串（或海纜離開風場處）出發", centroid: "風場中心（沒有變電站資料）" }[p.start_basis];
    return `<b>${esc(p.farm)} → ${esc(p.grid)}</b><span>${n.src === "none" ? "施工中，尚未發電" : `${num((n.mw || 0) * (p.share ?? 1))} MW${(p.share ?? 1) < 1 ? `（全場的 ${Math.round(p.share * 100)}%）` : ""}・${n.src === "taipower" ? "台電即時" : "推估"}`}` +
      (from ? `<br>起點：${from}` : "") + `<br>路線：${via}，上岸後直線接到併網點（陸上路徑示意）<br>併網點：${BASIS[p.grid_basis] || ""}</span>`;
  }
  const OSS_BASIS = { satellite: "Sentinel-2 衛星影像偵測（非官方座標）", export_end: "輸出海纜海上端點（布告座標）",
    schematic: "業者附圖判讀", centroid: "沒有資料，用風場中心" };
  function ossTip(p) {
    return `<b>${esc(p.farm)} 海上變電站</b><span>位置依據：${OSS_BASIS[p.basis] || (p.basis === "no_oss" ? "沒有海上變電站，電力流向起點" : esc(p.basis))}</span>`;
  }
  // 廊道外圍與案場範圍的提示；案場範圍的屬性少，從同一條廊道的外圍補
  function corridorTip(p) {
    const outer = p.kind === "corridor" ? p : st.grid.features.find((f) => f.properties.kind === "corridor" && f.properties.name === p.name && f.properties.zone === p.zone)?.properties || p;
    return `<b>${esc(p.name)}${p.zone ? " " + esc(p.zone) : ""}${p.kind === "corridor_lane" ? `・案場 ${p.lane}` : ""}</b><span>共同上岸廊道（台電規劃）` +
      (outer.lanes ? `<br>可供 ${outer.lanes} 家案場、上岸端寬約 ${num(outer.shore_m)} m、20 m 等深線寬約 ${num(outer.isobath_m)} m、長約 ${outer.length_km} km` : "<br>公告只有範圍四角，沒有劃分案場") +
      (outer.extra_landing ? `<br>${esc(outer.extra_landing)}` : "") +
      `</span>`;
  }

  // 「聲明」面板的逐筆依據：海上變電站、併網點、風場對應的併網點、台電機組
  function aboutHtml(sec) {
    if (!st.power || !st.grid) return "";
    const F = st.grid.features.map((f) => f.properties);
    const fname = (id) => farmProp(id)?.name || id;
    const oss = F.filter((p) => p.kind === "oss").map((p) => `<li><b>${esc(p.farm)}</b>：${esc(OSS_BASIS[p.basis] || (p.basis === "no_oss" ? "沒有海上變電站" : p.basis))}。${esc(p.note || "")}</li>`);
    const gp = F.filter((p) => p.kind === "grid_point").map((p) => `<li><b>${esc(p.name)}</b>（${esc(p.address)}）<br>提到的公開文件：${esc(p.named_in)}<br>座標：${esc(p.coord_basis)}</li>`);
    const map2 = Object.entries(st.power.farms).filter(([, c]) => c.grid).map(([id, c]) => {
      const to = [[c.grid, c.grid_share || 1, c.grid_basis], ...(c.grid_also || []).map((x) => [x.grid, x.share, x.basis || c.grid_basis])]
        .map(([g, sh, b]) => `${esc(gridName(g))}${sh < 1 ? `（${Math.round(sh * 100)}%）` : ""}・${esc(BASIS[b] || "")}`).join("；");
      return `<li><b>${esc(fname(id))}</b> → ${to}${c.grid_note ? `<br>${esc(c.grid_note)}` : ""}</li>`;
    });
    const tp = Object.entries(st.power.farms).filter(([, c]) => c.taipower?.length).map(([id, c]) =>
      `<li><b>${esc(fname(id))}</b>：${esc(c.taipower.join("、"))}${c.taipower_share_with ? `（與${esc(fname(c.taipower_share_with))}合計，依風機數拆分）` : ""}</li>`);
    return sec("海上變電站位置", oss) + sec("併網點（台電變電所）", gp) + sec("風場接到哪個併網點", map2) + sec("台電即時發電量的機組對應", tp);
  }

  // ---------------------------------------------------------------- 開關、啟動
  function setVisible(on) {
    st.on = on;
    for (const id of ["power-routes", "power-routes-est", "oss-points"]) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    if (st.canvas) st.canvas.style.display = on ? "" : "none";
    if (!on) { cancelAnimationFrame(st.raf); st.raf = 0; } else play();
  }
  function init(power, grid) {
    st.power = power; st.grid = grid;
    st.routes = grid.features.filter((f) => f.properties.kind === "route")
      .map((f, i) => ({ farm_id: f.properties.farm_id, grid: f.properties.grid, share: f.properties.share ?? 1, coords: f.geometry.coordinates, offset: i * 37 }));
    st.gridPts = grid.features.filter((f) => f.properties.kind === "grid_point")
      .map((f, i) => ({ id: f.properties.id, coord: f.geometry.coordinates, offset: i * 0.37 }));
  }
  function start() {
    // 手機沒有滑鼠移過：點狀態列的燈號就在下面顯示同樣的說明
    document.getElementById("power-status")?.addEventListener("click", (e) => {
      if (!matchMedia("(hover: none)").matches) return;
      e.stopPropagation();
      const el = e.currentTarget, tip = document.getElementById("tooltip"), r = el.getBoundingClientRect();
      const [h, ...rest] = el.title.split("\n");
      tip.innerHTML = `<b>${esc(h)}</b><span>${rest.map(esc).join("<br>")}</span>`;
      tip.hidden = false;
      tip.style.left = Math.max(12, Math.min(r.left, innerWidth - tip.offsetWidth - 12)) + "px";
      tip.style.top = r.bottom + 6 + "px";
      setTimeout(() => document.addEventListener("click", () => { tip.hidden = true; }, { once: true }), 0);
    });
    ensureCanvas();
    map.on("resize", () => st.canvas && play());
    document.addEventListener("visibilitychange", () => { if (!document.hidden) { loadTaipower(); play(); } });
    Met.onUpdate(update);
    setInterval(() => { if (!document.hidden) { update(); renderStatus(); } }, 60000); // 跨過午夜也會轉黃燈
    setInterval(() => { if (!document.hidden) loadTaipower(); }, TP_REFRESH_MIN * 60000);
    loadTaipower();
    play();
  }
  // 地圖圖層（加在海纜下面、風機上面的位置由 app.js 決定）
  const MW = ["coalesce", ["get", "mw"], 0];
  const layers = () => [
    // 共同廊道：外圍淡色、各案場（一家開發商一條）較深、竹南的分區邊界用虛線
    { id: "corridors-fill", type: "fill", source: "grid", filter: ["==", ["get", "kind"], "corridor"],
      paint: { "fill-color": COLOR, "fill-opacity": 0.07 }, layout: { visibility: "none" } },
    { id: "corridors-lane", type: "fill", source: "grid", filter: ["==", ["get", "kind"], "corridor_lane"],
      paint: { "fill-color": COLOR, "fill-opacity": 0.3 }, layout: { visibility: "none" } },
    { id: "corridors-line", type: "line", source: "grid", filter: ["==", ["get", "kind"], "corridor"],
      paint: { "line-color": COLOR, "line-width": 1.2 }, layout: { visibility: "none" } },
    { id: "corridors-boundary", type: "line", source: "grid", filter: ["==", ["get", "kind"], "corridor_boundary"],
      paint: { "line-color": COLOR, "line-width": 1, "line-opacity": 0.6, "line-dasharray": [3, 2] }, layout: { visibility: "none" } },
    { id: "power-routes", type: "line", source: "grid", filter: ["all", ["==", ["get", "kind"], "route"], ["!=", ["get", "grid_basis"], "estimate"]],
      paint: { "line-color": COLOR, "line-opacity": 0.55, "line-width": ["interpolate", ["linear"], MW, 0, 0.8, 300, 2.5, 900, 5] },
      layout: { "line-join": "round", "line-cap": "round" } },
    { id: "power-routes-est", type: "line", source: "grid", filter: ["all", ["==", ["get", "kind"], "route"], ["==", ["get", "grid_basis"], "estimate"]],
      paint: { "line-color": COLOR, "line-opacity": 0.5, "line-dasharray": [2, 2], "line-width": ["interpolate", ["linear"], MW, 0, 0.8, 300, 2.5, 900, 5] },
      layout: { "line-join": "round" } },
    // 海上變電站（脈搏起點）：深色圓點、發電量色外框
    { id: "oss-points", type: "circle", source: "grid", filter: ["all", ["==", ["get", "kind"], "oss"], ["!=", ["get", "basis"], "no_oss"]],
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 2.5, 12, 5], "circle-color": "#1b1b1b",
        "circle-stroke-color": COLOR, "circle-stroke-width": 1.5 } },
    { id: "grid-points", type: "circle", source: "grid", filter: ["==", ["get", "kind"], "grid_point"],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 7, ["+", 2.5, ["/", ["sqrt", MW], 7]], 11, ["+", 4, ["/", ["sqrt", MW], 3.5]]],
        "circle-color": ["case", [">", MW, 0], COLOR, "#3a3a3a"],
        "circle-stroke-color": "#efefef", "circle-stroke-width": 1.2,
      } },
  ];

  return { init, start, layers, setVisible, farmHtml, gridTip, routeTip, corridorTip, ossTip, aboutHtml, color: COLOR,
    status: () => ({ rt: st.rt?.time, rtErr: st.rtErr, now: st.now }) };
})();
