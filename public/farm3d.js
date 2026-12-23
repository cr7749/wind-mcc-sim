// 3D 檢視：點了有支援的風場後，地圖左上角（和風場清單）出現「3D 檢視」，按下去蓋上整頁的 3D 畫面，隨時可回 2D 地圖。
// 資料沿用 2D 地圖已載入的（風機座標、海纜、變電站、台電發電量、Open-Meteo 風向、AIS 船位），不另外抓也不另外連線。
// 場景在 farm3d-scene.js，第一次打開才載入（Three.js 約 700 KB），不影響平常開地圖的速度。
const Farm3D = (() => {
  // 有逐支風機座標的風場都有 3D。水下基礎的型式、腳數、樁數、水深查自下列公開報導（2026-12-23 查，讀的是搜尋摘要，沒有逐篇核對原文）；
  // depth＝畫面取的水深，depthText＝依據（null＝沒查到，depth 是假設）；pile＝入土深度，腳距、斜撐數、變電站基礎都是示意。
  // 海洋示範、允能：Power Technology、oedigital；海能、台電一期：offshoreWIND.biz、Jan De Nul；台電二期：FoundOcean；
  // 大彰化：鏡週刊、offshoreWIND.biz、NGI；彰芳西島：Boskalis、Sika；海龍、渢妙：offshoreWIND.biz、Power Technology；中能：yam（93 支基樁／31 座）
  const jacket = (legs, pile = 80) => ({ type: "jacket", legs, foot: "pile", pile, text: `${legs === 3 ? "三" : "四"}腳管架式＋${legs} 支基樁` });
  const mono = (dia, text) => ({ type: "mono", dia, pile: 40, text });
  const BUCKET = { type: "jacket", legs: 3, foot: "bucket", pile: 12, text: "管架式＋吸力沉箱（腳數為示意）" };
  const SITE = {
    formosa1: { depth: 22, depthText: "15～30 m", fnd: mono(8, "單樁式（最大直徑 8.4 m）") },
    haineng: { depth: 45, depthText: "最深 55 m", fnd: { ...jacket(4, 75), text: "管架式＋4 支基樁" } },
    gc_se: { depth: 40, depthText: "34～45 m", fnd: jacket(3, 85) },
    gc_sw: { depth: 40, depthText: "24～45 m", fnd: jacket(3, 85), fnd2: BUCKET },
    gc_nw: { depth: 36, depthText: "24～44 m", fnd: BUCKET },
    zhongneng: { depth: 35, depthText: null, fnd: { ...jacket(3), text: "管架式＋3 支基樁" } },
    changfang: { depth: 32, depthText: "25～40 m", fnd: jacket(3) },
    xidao: { depth: 32, depthText: "25～40 m", fnd: jacket(3) },
    yunneng: { depth: 20, depthText: "7～35 m", fnd: mono(10, "單樁式（直徑約 10 m）") },
    hailong2: { depth: 48, depthText: "41～56 m", fnd: jacket(3) },
    hailong3: { depth: 48, depthText: "41～56 m", fnd: jacket(3) },
    tpc1: { depth: 25, depthText: null, fnd: jacket(4) },
    tpc2: { depth: 35, depthText: null, fnd: jacket(4) },
    fengmiao1: { depth: 58, depthText: "52～64 m", fnd: jacket(3) },
  };
  const DOWNWIND = ["HTW5.2-127"]; // 日立下風型：轉子在塔的背風側
  const VIEWS = { farm: "全場", oss: "變電站近看", under: "水下透視" };
  const st = { fid: null, open: false, scene: null, sceneFid: null, view: "oss", tok: 0, groups: [], sel: null, near: [], shipTimer: 0, el: null, ctrl: null, timer: 0, back: null };
  const has = (fid) => fid in SITE;
  const farm = () => S.farms.features.find((f) => f.properties.id === st.fid).properties;
  const num = (x, d = 0) => (x == null ? "—" : x.toLocaleString("zh-TW", { maximumFractionDigits: d, minimumFractionDigits: d }));

  // ---------------------------------------------------------------- 入口
  class Control {
    onAdd() {
      const b = (st.ctrl = document.createElement("button"));
      b.type = "button";
      b.className = "maplibregl-ctrl map-ico v3-open";
      b.textContent = "3D";
      b.hidden = true;
      b.addEventListener("click", () => open(st.fid));
      return b;
    }
    onRemove() { st.ctrl.remove(); }
  }
  function select(fid) {
    if (st.open) return;
    st.fid = has(fid) ? fid : null;
    if (!st.ctrl) return;
    st.ctrl.hidden = !st.fid;
    if (st.fid) { st.ctrl.title = `3D 檢視・${farm().name}`; st.ctrl.setAttribute("aria-label", st.ctrl.title); }
  }

  // ---------------------------------------------------------------- 畫面
  function build() {
    const el = (st.el = document.createElement("section"));
    el.id = "view3d";
    el.hidden = true;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.innerHTML = `
      <div class="v3-stage"></div>
      <div class="v3-msg" role="status">3D 畫面載入中…</div>
      <header class="v3-top">
        <div class="v3-left"><div class="v3-title v3-box"><b></b><small>3D 風場示意</small></div>
          <button type="button" class="v3-info v3-box" aria-label="畫面說明與限制" title="畫面說明與限制" aria-expanded="false" aria-controls="v3-note">ⓘ</button></div>
        <div class="v3-seg v3-box"><button type="button" class="v3-back">2D 地圖</button><button type="button" aria-pressed="true">3D 檢視</button></div>
        <div class="v3-compass v3-box" title="N＝北方；黃色箭頭＝風吹去的方向"><svg viewBox="-26 -26 52 52" width="50" height="50" aria-hidden="true">
          <circle r="14" fill="none" stroke="#474747"/><g class="n"><path d="M0-14 3-19H-3Z" fill="#dc3c3d"/><text y="-19.5" text-anchor="middle">N</text></g>
          <g class="w"><path d="M0 10V-3" stroke="#ffe08a" stroke-width="2.5"/><path d="M0-11 5-2H-5Z" fill="#ffe08a"/></g></svg></div>
      </header>
      <ul id="v3-note" class="v3-note v3-box" hidden></ul>
      <aside id="v3-list" class="v3-list v3-box" aria-label="船舶清單" inert><div><b>船舶清單</b><button type="button" class="v3-x">收合 ✕</button></div><ul></ul></aside>
      <div class="v3-bottom">
        <div class="v3-mini2d v3-box"><button type="button" title="回到 2D 地圖" aria-label="回到 2D 地圖"><span>2D 地圖</span></button></div>
        <div class="v3-side">
          <div class="v3-card v3-box"></div>
          <div class="v3-seg v3-views v3-box" role="group" aria-label="視角">${Object.entries(VIEWS).map(([k, v]) => `<button type="button" data-view="${k}">${v}</button>`).join("")}</div>
        </div>
      </div>`;
    document.body.append(el);
    el.querySelector(".v3-back").addEventListener("click", close);
    el.querySelector(".v3-mini2d > button").addEventListener("click", () => {
      close();
      if (MOBILE.matches) $('#tabs [data-tab="map"]').click(); // 手機可能是從「風場」分頁進來的
    });
    el.querySelector(".v3-info").addEventListener("click", () => showNote(el.querySelector(".v3-note").hidden));
    el.querySelector(".v3-stage").addEventListener("pointerdown", () => { showNote(false); if (st.list && tight()) showList(false); }); // 點畫面就收起說明；畫面窄時連清單一起收
    el.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));
    el.querySelector(".v3-card").addEventListener("click", (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "close") st.scene?.select(null);
      if (act === "area") { setArea(coverage().better, false); syncShips(); }
      if (act === "fly") fly();
      if (act === "list") showList(!st.list);
      if (act === "back") backToList();
    });
    el.querySelector(".v3-list").addEventListener("click", (e) => {
      if (e.target.closest(".v3-x")) { showList(false); return el.querySelector("[data-act=list]")?.focus({ preventScroll: true }); }
      const id = Number(e.target.closest("[data-ship]")?.dataset.ship);
      if (!id || !st.scene) return;
      syncShips(); // 清單上的船可能剛離開，先更新再選
      const ret = st.ret || { view: st.view, pose: st.scene.pose() }; // 連點好幾艘時，返回的是最初的畫面
      st.scene.select(id);
      if (st.sel) st.ret = ret;
      if (tight()) showList(false);
      fly();
    });
    document.addEventListener("keydown", (e) => {
      if (!st.open) return;
      if (e.key === "Escape") return !el.querySelector(".v3-note").hidden ? showNote(false) : st.list ? showList(false) : st.ret ? backToList() : close();
      if (e.key !== "Tab") return;
      // 焦點留在 3D 畫面裡，不要跑到底下的地圖
      const f = [...el.querySelectorAll("button")].filter((b) => b.offsetParent && !b.closest("[inert]")), i = f.indexOf(document.activeElement);
      if (i < 0 || (e.shiftKey ? i === 0 : i === f.length - 1)) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
    });
    document.addEventListener("visibilitychange", () => { if (st.open) document.hidden ? st.scene?.stop() : st.scene?.start(); });
    Met.onUpdate(() => setTimeout(() => { if (st.open) sync(); })); // 等 Power 先算完新的發電量
    new ResizeObserver(() => inset()).observe(el.querySelector(".v3-side"));
  }
  // 左下角的小地圖：把 2D 地圖本身搬進來縮小顯示，所以船位、圖層都和 2D 一致，也不用多開一張地圖；回 2D 時搬回原位、還原視野
  const mini = { home: null, cam: null, eye: null, key: "" };
  function dockMap() {
    const box = map.getContainer();
    mini.cam = { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() };
    map.stop();
    mini.home = document.createComment("map");
    box.replaceWith(mini.home);
    st.el.querySelector(".v3-mini2d").prepend(box);
    map.resize();
    if (!mini.eye) {
      const e = document.createElement("div");
      e.className = "v3-eye";
      e.innerHTML = `<svg viewBox="-22 -22 44 44" width="44" height="44" aria-hidden="true"><path d="M0 0-11-19A22 22 0 0 1 11-19Z"/><circle r="4.5"/></svg>`;
      mini.eye = new maplibregl.Marker({ element: e, rotationAlignment: "map" });
    }
    mini.key = "";
    lookAt(0, farmCentre());
  }
  function undockMap() {
    if (!mini.home) return;
    mini.eye.remove();
    map.stop();
    mini.home.replaceWith(map.getContainer());
    mini.home = null;
    map.resize();
    map.jumpTo(mini.cam);
  }
  // 標出 3D 正在看的位置和方向（北方朝上）；看的地方跑出風場時，小地圖把範圍拉大
  function lookAt(a, [lon, lat]) {
    if (!mini.home) return;
    mini.eye.setLngLat([lon, lat]).setRotation((-a * 180) / Math.PI).addTo(map);
    const [s, w, n, e] = boxOf(), out = lon < w || lon > e || lat < s || lat > n;
    const key = out ? `${lon.toFixed(2)},${lat.toFixed(2)}` : "in";
    if (key === mini.key) return;
    map.fitBounds([[Math.min(w, lon), Math.min(s, lat)], [Math.max(e, lon), Math.max(n, lat)]], { padding: 12, bearing: 0, pitch: 0, duration: mini.key ? 400 : 0 });
    mini.key = key;
  }
  // 說明平常收在左上角的 ⓘ 裡，不擋畫面
  function showNote(on) {
    if (on && st.list) showList(false);
    st.el.querySelector(".v3-note").hidden = !on;
    st.el.querySelector(".v3-info").setAttribute("aria-expanded", String(on));
  }
  function fly() { // 飛到選取的風機、變電站或船
    if (!st.sel || !st.scene) return;
    if (st.view !== "under") st.view = null;
    st.scene.focus(st.sel.id); render(); inset(true);
  }
  // 從清單點進某艘船之後返回：鏡頭回到點船之前，清單再滑出來
  function backToList() {
    const { view, pose } = st.ret, id = st.sel.id;
    st.scene.select(null);
    st.view = view;
    st.scene.setPose(pose);
    showList(true); inset(true);
    st.el.querySelector(`.v3-list [data-ship="${id}"]`)?.focus({ preventScroll: true });
  }
  const message = (t) => { const m = st.el.querySelector(".v3-msg"); m.hidden = !t; m.textContent = t || ""; };

  // 依機型、基礎分組。大彰化西南：第一階段（113 年第 145 號布告）8 MW＋基樁，第二階段 14 MW＋吸力沉箱；
  // 海洋示範有 2 支 4 MW，資料沒寫是哪兩支，全部畫成 6 MW，卡片上註明
  function groupsOf(fid) {
    const p = farm(), s = SITE[fid], ms = Power.farm(fid).models.map((m) => ({ ...m, downwind: DOWNWIND.includes(m.name) }));
    const ts = S.turbines.features.filter((f) => f.properties.farm === p.name);
    const g = (model, foundation, list) => ({ model, foundation, turbines: list.map((f) => ({ id: f.properties.id, coord: f.geometry.coordinates })) });
    if (fid === "gc_sw") {
      const first = (f) => f.properties.source_notice.startsWith("113 年第 145 號");
      return [g(ms.find((m) => m.rated_kw === 8000), s.fnd, ts.filter(first)), g(ms.find((m) => m.rated_kw === 14000), s.fnd2, ts.filter((f) => !first(f)))];
    }
    return [g(ms.reduce((a, b) => (b.rated_kw > a.rated_kw ? b : a)), s.fnd, ts)];
  }
  const gridOf = (fid, kind) => S.grid.features.filter((f) => f.properties.farm_id === fid && f.properties.kind === kind);
  const cablesOf = (fid, kind) => S.cables.features.filter((f) => f.properties.farm_id === fid && f.properties.kind === kind);
  const hasOss = (fid) => gridOf(fid, "oss").some((f) => f.properties.basis !== "no_oss");
  function sceneData(fid) {
    const ring = S.farms.features.find((f) => f.properties.id === fid).geometry.coordinates[0];
    const lines = (list) => list.map((f) => f.geometry.coordinates), routes = gridOf(fid, "route"), exp = cablesOf(fid, "export");
    const pts = st.groups.flatMap((g) => g.turbines.map((t) => t.coord)), mid = [0, 1].map((k) => pts.reduce((a, p) => a + p[k], 0) / pts.length);
    const off = (p) => Math.hypot((p[0] - mid[0]) * 0.91, p[1] - mid[1]);
    return {
      groups: st.groups, depth: SITE[fid].depth, ring, hasOss: hasOss(fid),
      origin: hasOss(fid) ? gridOf(fid, "oss")[0].geometry.coordinates : pts.reduce((a, b) => (off(b) < off(a) ? b : a)),
      cables: lines(cablesOf(fid, "array")), exports: lines(exp.length ? exp : routes),
      routes: routes.map((f) => ({ name: Power.gridName(f.properties.grid), coords: f.geometry.coordinates })),
    };
  }

  async function open(fid) {
    if (!has(fid) || st.open) return;
    if (!st.el) build();
    const tok = ++st.tok;
    st.fid = fid; st.open = true; st.sel = st.ret = null; st.view = "oss"; st.groups = groupsOf(fid);
    st.back = document.activeElement;
    $("#tooltip").hidden = true;
    st.el.hidden = false; showNote(false); st.near = []; showList(false);
    dockMap();
    st.el.setAttribute("aria-label", `${farm().name} 3D 檢視`);
    st.el.querySelector(".v3-title b").textContent = farm().name;
    st.el.querySelector("[data-view=oss]").textContent = hasOss(fid) ? VIEWS.oss : "風機近看";
    st.el.querySelector(".v3-back").focus({ preventScroll: true });
    // 蓋住地圖時停掉底下的動畫，省電
    Flow.setVisible(false); Power.setVisible(false);
    st.timer = setInterval(sync, 5000);
    st.shipTimer = setInterval(syncShips, 2000);
    render();
    try {
      if (st.sceneFid !== fid) {
        st.scene?.dispose(); st.scene = st.sceneFid = null;
        message("3D 畫面載入中…");
        const mod = await import("./farm3d-scene.js");
        st.big = mod.BIG_SCALE;
        await new Promise((r) => setTimeout(r, 30)); // 先讓「載入中」畫出來
        if (!st.open || st.tok !== tok) return; // 載入途中就按了返回，或換了風場
        st.scene = mod.createScene(st.el.querySelector(".v3-stage"), sceneData(fid), {
          quality: S.cfg.view3d?.quality ?? "auto", mobile: MOBILE.matches || TOUCH,
          onSelect: (t) => { st.sel = t; st.ret = null; render(); },
          onFly: fly, // 雙擊
        });
        st.sceneFid = fid;
        st.scene.onLost = () => message("顯示卡中斷了 3D 畫面，請回 2D 地圖後重新整理網頁");
        const n = st.el.querySelector(".v3-compass .n"), w = st.el.querySelector(".v3-compass .w");
        st.scene.onFrame = (a, at) => { // a＝鏡頭在目標的哪個方位；羅盤跟著轉
          const deg = (a * 180) / Math.PI;
          lookAt(a, at);
          n.setAttribute("transform", `rotate(${deg.toFixed(1)})`);
          w.setAttribute("transform", `rotate(${(deg + (wind().wd ?? 45) + 180).toFixed(1)})`);
        };
      }
      st.scene.select(null);
      sync(); syncShips(); inset();
      st.scene.setView(st.view, true);
      if (!document.hidden) st.scene.start();
      message("");
    } catch (e) {
      console.error(e);
      message("這個瀏覽器開不了 3D 畫面（需要 WebGL 2），請回 2D 地圖");
    }
  }
  function close() {
    if (!st.open) return;
    st.open = false;
    clearInterval(st.timer); clearInterval(st.shipTimer);
    st.scene?.stop();
    st.el.hidden = true;
    undockMap();
    Power.setVisible(LAYER_ON["電力流向"] !== false);
    Flow.setVisible(LAYER_ON["風場流線"] !== false && !Sat.shown());
    st.back?.focus?.({ preventScroll: true });
  }
  function setView(v) {
    st.view = v;
    st.scene?.setView(v);
    render();
  }

  // ---------------------------------------------------------------- 資料：風、發電量
  function wind() {
    const m = Met.at(st.fid);
    return { wd: m?.wd ?? null, v: Power.status().now[st.fid]?.v100 ?? null };
  }
  // 天氣代碼（WMO）的中文
  const WEATHER = { 0: "晴", 1: "晴時多雲", 2: "多雲", 3: "陰", 45: "霧", 48: "霧", 51: "毛毛雨", 53: "毛毛雨", 55: "毛毛雨", 56: "凍雨", 57: "凍雨", 61: "小雨", 63: "雨", 65: "大雨", 66: "凍雨", 67: "凍雨",
    71: "雪", 73: "雪", 75: "雪", 77: "雪", 80: "陣雨", 81: "陣雨", 82: "大陣雨", 85: "陣雪", 86: "陣雪", 95: "雷雨", 96: "雷雨", 99: "雷雨" };
  const PHASE = { day: "白天", dawn: "清晨", dusk: "黃昏", night: "夜晚" };
  function sync() { st.phase = st.scene?.setEnv({ time: Date.now(), code: Met.at(st.fid)?.code ?? null }); st.scene?.setWind({ ...wind(), idle: Power.status().now[st.fid]?.online === false }); render(); }

  // ---------------------------------------------------------------- AIS 船舶：沿用 2D 收到的船位
  const SHIP_KM = 6;
  const shipsOn = () => LAYER_ON["AIS"] !== false;
  const boxOf = () => {
    const r = S.farms.features.find((f) => f.properties.id === st.fid).geometry.coordinates[0], x = r.map((p) => p[0]), y = r.map((p) => p[1]);
    return [Math.min(...y), Math.min(...x), Math.max(...y), Math.max(...x)];
  };
  // 目前的 AIS 訂閱範圍有沒有涵蓋這個風場；沒有的話，哪個範圍有
  function coverage() {
    const [s, w, n, e] = boxOf(), A = S.cfg.ais.areas;
    const full = (b) => b[0] <= s && b[1] <= w && b[2] >= n && b[3] >= e, b = A[S.area].bbox;
    const now = full(b) ? "full" : b[0] < n && b[2] > s && b[1] < e && b[3] > w ? "part" : "none";
    return { now, better: now === "full" ? null : Object.keys(A).find((k) => full(A[k].bbox)) };
  }
  function syncShips() {
    if (!st.open || !st.scene || st.sceneFid !== st.fid) return;
    const [s, w, n, e] = boxOf(), dy = SHIP_KM / 110.8, dx = SHIP_KM / 101.5;
    st.near = !shipsOn() ? [] : [...S.vessels.values()].filter((v) => v.lat != null && v.lat > s - dy && v.lat < n + dy && v.lon > w - dx && v.lon < e + dx);
    st.scene.setShips(st.near.map((v) => {
      const cat = catOf(v), k = shipKind(v), size = shipSize(v), len = size.len || (cat === "merchant" ? 120 : cat === "fishing" ? 20 : 40);
      return { id: v.mmsi, name: v.name || `MMSI ${v.mmsi}`, coord: [v.lon, v.lat], hdg: heading(v)[0], len, beam: size.beam || (k ? null : Math.max(4, len / 6.5)),
        shape: k ? k.ship?.shape || k.kind : cat === "work" ? "work" : cat === "merchant" ? "aft" : "fore", color: SHIP_CATS[cat].color, stale: isStale(v) };
    }));
    render();
  }
  // 船頭方向：船艏向 → 航向（有在動才算）→ 上次知道的方向 → 都沒有就先畫朝北，卡片上註明是假設
  const deg = (x) => `${Math.round(x)}°`;
  const heading = (v) => (v.hdg != null ? [v.hdg, "船艏向", deg(v.hdg)] : v.cog != null && v.sog >= 0.5 ? [v.cog, "航向", deg(v.cog)]
    : v.dir != null ? [v.dir, "船頭方向", `${deg(v.dir)}<small>沒回報，沿用上次的</small>`] : [0, "船頭方向", "沒回報<small>模型先畫朝北</small>"]);
  // 船舶清單：點卡片上的船數滑出來，點一艘就飛過去
  const isIn = (v) => !!v.farms.get(st.fid)?.inside;
  const tight = () => MOBILE.matches || innerWidth < 1000; // 畫面窄：選了船就收起清單，不擋船
  function showList(on) {
    const el = st.el.querySelector(".v3-list");
    if (on) showNote(false);
    st.list = on;
    el.classList.toggle("on", on); el.inert = !on;
    render();
  }
  function renderList() {
    if (!st.list) return;
    const el = st.el.querySelector(".v3-list"), ul = el.querySelector("ul"), c = farmCentre();
    const d = new Map(st.near.map((v) => [v, Geo.distKm(c[0], c[1], v.lon, v.lat)]));
    const rank = (v) => (shipKind(v)?.ship ? 0 : shipKind(v) ? 1 : 2);
    const sorted = [...st.near].sort((a, b) => rank(a) - rank(b) || d.get(a) - d.get(b));
    const li = (v) => `<li><button type="button" data-ship="${v.mmsi}" aria-current="${st.sel?.kind === "ship" && st.sel.id === v.mmsi}"${isStale(v) ? ' class="stale"' : ""}>
      <i style="background:${SHIP_CATS[catOf(v)].color}"></i><b>${esc(v.name || `MMSI ${v.mmsi}`)}</b><span>${v.sog != null ? `${v.sog.toFixed(1)} 節` : "—"}</span><small>${kindLabel(v)}</small></button></li>`;
    const part = (t, list) => (list.length ? `<li class="v3-sec">${t} ${list.length} 艘</li>${list.map(li).join("")}` : "");
    const html = part("風場內", sorted.filter(isIn)) + part(`周邊 ${SHIP_KM} km`, sorted.filter((v) => !isIn(v))) || `<li class="v3-sec">目前沒有船</li>`;
    if (html === st.listHtml) return;
    const f = ul.contains(document.activeElement) && document.activeElement.dataset.ship;
    ul.innerHTML = st.listHtml = html;
    if (f) ul.querySelector(`[data-ship="${f}"]`)?.focus({ preventScroll: true });
  }
  const farmCentre = () => { const [s, w, n, e] = boxOf(); return [(w + e) / 2, (s + n) / 2]; };
  function shipRow() {
    const line = (t, list) => `<p class="v3-line v3-ships"><span>船舶（AIS）</span>${list ? `<button type="button" data-act="list" aria-expanded="${!!st.list}" aria-controls="v3-list">${t}<i>›</i></button>` : t}</p>`;
    if (!shipsOn()) return line("2D 地圖的 AIS 圖層關著");
    const c = coverage(), inside = st.near.filter(isIn).length;
    const n = `周邊 ${SHIP_KM} km ${st.near.length} 艘・場內 ${inside}`;
    const off = S.upstream !== "open" ? (st.near.length ? "（連線中斷）" : "") : "";
    const text = c.now === "none" ? "不在 AIS 訂閱範圍" : S.upstream !== "open" && !st.near.length ? "AIS 未連線" : n + off + (c.now === "part" ? "（只涵蓋部分）" : "");
    return line(text, st.near.length > 0) + (c.better ? `<button type="button" class="v3-area" data-act="area">AIS 改訂閱「${esc(S.cfg.ais.areas[c.better].label)}」，才看得到這裡${c.now === "part" ? "全部" : ""}的船</button>` : "");
  }

  function render() {
    if (!st.el) return;
    st.el.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === st.view)));
    const big = st.view === "farm" || st.view === "under";
    const s = SITE[st.fid], arr = cablesOf(st.fid, "array"), sch = [...arr, ...cablesOf(st.fid, "export")].some((f) => f.properties.precision === "schematic"), idle = Power.status().now[st.fid]?.online === false;
    const notes = [
      `點風機${hasOss(st.fid) ? "、變電站" : ""}或船看資料，雙擊飛過去；拖曳旋轉、滾輪或雙指縮放`,
      farm().status === "施工中" && "施工中，畫的是全部完工的樣子",
      "左下角是縮小的 2D 地圖，綠色扇形是 3D 正在看的位置和方向，點一下回到 2D",
      big ? `設備放大 ${st.big || 2.5} 倍` : "風機間距與大小照實際比例（輪轂高度為假設）",
      st.view === "under" ? `水深${s.depthText ? `取約 ${s.depth} m` : `沒查到，假設 ${s.depth} m`}` : hasOss(st.fid) && "變電站外型為示意",
      st.view === "under" && (!arr.length ? "陣列海纜沒有公告線位，未畫" : sch ? "部分或全部海纜線位為示意" : "陣列海纜依公告或業者座標"),
      "基礎細部為示意",
      "台電只公布整場發電量，沒有單支風機的資料",
      idle ? "尚未發電，葉片不轉" : "葉片轉動依風速示意，不是各機實際狀態",
      Met.at(st.fid) ? "天氣、風、浪、海流是 Open-Meteo 模式預報，不是實測；畫面只跟著天氣和現在時間變，海面起伏不代表實際浪高"
        : "還沒有海氣象資料：天空畫成一般多雲，風向假設東北",
      st.view === "under" ? "水下透視固定用明亮光線" : st.phase !== "day" && "夜間燈光為示意",
      st.near.length && `船位是 AIS 最後回報的位置；外型依船種示意，不是該船實際樣貌；沒回報船頭方向的船先畫朝北或沿用上次的方向，不可用於航行。${[...new Set(st.near.map((v) => v.attribution).filter(Boolean))].join("；")}`,
    ].filter(Boolean).map((t) => `<li>${esc(t)}</li>`).join("");
    renderList();
    if (notes !== st.notes) st.el.querySelector(".v3-note").innerHTML = st.notes = notes;
    // 內容沒變就不重畫，焦點才不會跑掉
    const card = st.el.querySelector(".v3-card"), html = st.sel ? pickHtml() : farmHtml();
    if (html !== st.html) {
      const act = card.contains(document.activeElement) && document.activeElement.dataset.act;
      card.innerHTML = st.html = html;
      if (act) card.querySelector(`[data-act="${act}"]`)?.focus({ preventScroll: true });
    }
  }
  // 手機的面板佔很大一塊：告訴場景哪裡被蓋住，把風機移到露出的部分
  function inset(force) {
    if (!st.open || !st.scene) return;
    if (st.sel && st.view && force !== true) return; // 點選時卡片變高，不要把剛點的風機推出畫面；「飛到這裡」才重新置中
    const land = LANDSCAPE.matches, side = st.el.querySelector(".v3-side"), bottom = st.el.querySelector(".v3-side");
    const narrow = !MOBILE.matches && innerWidth < 1100; // 電腦窄視窗：主體往左移，不被卡片蓋住
    st.scene.setInset(land || narrow ? side.offsetWidth : 0, MOBILE.matches && !land ? bottom.offsetHeight : 0);
  }
  // 海氣象：四格文字（天氣、風、浪、海流），單位同 2D 地圖
  function metHtml() {
    const m = Met.at(st.fid), w = wind(), cell = (k, v, sub) => `<div><dt>${k}</dt><dd>${v}<small>${sub}</small></dd></div>`;
    const now = `${PHASE[st.phase] || ""} ${fmtTime(Date.now()).slice(0, 5)}`, dir = (d) => (d == null ? "" : Met.dirName(d));
    const v = w.v ?? m?.ws;
    return `<dl class="v3-met" title="Open-Meteo 模式預報，不是實測">
      ${cell("天氣", esc(m ? WEATHER[m.code] || "—" : "—"), now)}
      ${cell(w.v == null ? "風速" : "風速 100 m", v == null ? "—" : `${num(v, 1)} m/s`, dir(w.wd))}
      ${cell("浪高", m?.hs == null ? "—" : `${num(m.hs, 1)} m`, m?.tp == null ? "" : `週期 ${num(m.tp)} 秒`)}
      ${cell("海流", m?.cs == null ? "—" : `${num(m.cs * 1.943844, 1)} 節`, m?.cs == null ? "" : `往${dir(m.cd)}`)}</dl>`;
  }
  const row = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
  const gridNames = () => gridOf(st.fid, "route").map((f) => Power.gridName(f.properties.grid)).join("、") || Power.farm(st.fid).gridName;
  function farmHtml() {
    const p = farm(), n = Power.status().now[st.fid] || {}, rt = Power.status().rt, pw = Power.farm(st.fid);
    const src = n.src === "taipower" ? `台電 ${esc(rt.slice(11, 16))}` : n.src === "estimate" ? "依風速推估，非實測" : n.online === false ? "尚未併網" : "等資料";
    const mw = n.src === "taipower" ? num(n.mw, 1) : n.src === "estimate" ? num(n.mw) : "—";
    const pct = mw !== "—" && p.capacity_mw ? `・裝置容量的 ${num((n.mw / p.capacity_mw) * 100)}%` : "";
    return `<div class="v3-mw"><b>${mw}</b> MW<small>整場發電${pct}<br>${src}</small></div>
      <p class="v3-line">${pw.units.map(([m, k]) => `${k} 支 ${esc(m)}`).join("、")}<br>送往 ${esc(gridNames())}</p>
      ${metHtml()}
      ${shipRow()}`;
  }
  function pickHtml() {
    const head = (t, sub) => `<div class="v3-head"><div><b>${t}</b><small>${sub}</small></div><button type="button" class="v3-fly" data-act="fly">飛到這裡</button><button type="button" class="v3-x" data-act="close" aria-label="關閉">✕</button></div>`;
    if (st.sel.kind === "ship") {
      const v = S.vessels.get(st.sel.id);
      if (!v) return farmHtml();
      const h = heading(v), mins = Math.floor((Date.now() - v.time) / 60000);
      return (st.ret ? `<button type="button" class="v3-more v3-return" data-act="back">‹ 返回船舶清單</button>` : "") + head(esc(v.name || "（未知船名）"), `${kindLabel(v)}・MMSI ${v.mmsi}`) + `<dl class="v3-grid">${row("航速", v.sog != null ? `${v.sog.toFixed(1)} 節` : "—")}${row(h[1], h[2])}
        ${row("航行狀態", v.nav != null ? esc(NAV_STATUS[v.nav] || v.nav) : "—")}${row("船長", shipSize(v).len ? `${shipSize(v).len} m${shipSize(v).listed ? "<small>名冊</small>" : ""}` : "沒資料，大小為假設")}
        ${row("最後回報", `${mins < 1 ? "不到 1 分" : `${mins} 分`}前<small>${fmtTime(v.time)}</small>`)}${row("來源", esc([...v.sources].join("、")))}</dl>
        ${st.list || st.ret ? "" : `<button type="button" class="v3-more" data-act="list">船舶清單（${st.near.length} 艘）›</button>`}
        <p class="v3-attr">${kindBasis(v)}${kindBasis(v) && "<br>"}AIS 船型・${esc(shipTypeName(v.type))}</p>
        ${isStale(v) ? `<p class="v3-warn">超過 ${S.cfg.events.signal_lost_minutes} 分鐘沒更新，船可能已經不在這裡</p>` : ""}${v.attribution ? `<p class="v3-attr">${esc(v.attribution)}</p>` : ""}`;
    }
    if (st.sel.kind === "oss") {
      const o = S.grid.features.find((f) => f.properties.kind === "oss" && f.properties.farm_id === st.fid).properties;
      return head("海上變電站", "外型為通用示意") + `<dl class="v3-grid">${row("送往", esc(gridNames()))}${row("位置依據", esc(Power.ossBasis(o.basis)))}</dl>`;
    }
    const ft = S.turbines.features.find((f) => f.properties.farm === farm().name && f.properties.id === st.sel.id), t = ft.properties, [lon, lat] = ft.geometry.coordinates;
    const { model: m, foundation: fnd } = st.groups.find((g) => g.turbines.some((x) => x.id === t.id)), s = SITE[st.fid];
    const mw = (x) => num(x.rated_kw / 1000, x.rated_kw % 1000 ? 1 : 0);
    const mixed = st.fid === "formosa1" ? `<p class="v3-hint">${Power.farm(st.fid).units.map(([n, k]) => `${k} 支 ${esc(n)}`).join("、")}，資料沒寫各支是哪一種，一律畫成 ${esc(m.name)}</p>` : "";
    return head(`風機 ${esc(t.id)}`, `${mixed ? "主要 " : ""}${esc(m.name)}・${mw(m)} MW`) + `<dl class="v3-grid">${row("轉子直徑", `${num(m.rotor_m)} m`)}${row("風場水深", s.depthText || "沒查到")}
      <div class="wide"><dt>水下基礎</dt><dd>${fnd.text}</dd></div>
      <div class="wide"><dt>座標・${esc(t.source_notice)}</dt><dd>${t.dms ? esc(t.dms) : `${lat.toFixed(5)}°N ${lon.toFixed(5)}°E`}</dd></div></dl>${mixed}`;
  }

  return { Control, select, open, close, has, scene: () => st.scene };
})();
