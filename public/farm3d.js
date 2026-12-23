// 3D 檢視：點了有支援的風場後，地圖左上角（和風場清單）出現「3D 檢視」，按下去蓋上整頁的 3D 畫面，隨時可回 2D 地圖。
// 資料沿用 2D 地圖已載入的（風機座標、海纜、變電站、台電發電量、Open-Meteo 風向），不另外抓。
// 場景在 farm3d-scene.js，第一次打開才載入（Three.js 約 700 KB），不影響平常開地圖的速度。
const Farm3D = (() => {
  // 先支援大彰化東南：單一機型、每支都有公告座標、有陣列海纜示意線
  const FARMS = ["gc_se"];
  // 水下基礎。大彰化東南：三腳管架式、每座 3 支基樁（offshoreWIND.biz、鏡週刊 2021-04-09）；
  // 基樁長約 80～90 m（鏡週刊）；水深 34～45 m（各報導不一），畫面取 40 m。腳距、斜撐數是示意
  const FOUNDATION = { gc_se: { legs: 3, depth: 40, pile: 85, text: "三腳管架式＋3 支基樁" } };
  const VIEWS = { farm: "全場", oss: "變電站近看", under: "水下透視" };
  const st = { fid: null, open: false, scene: null, sceneFid: null, view: "oss", sel: null, el: null, ctrl: null, timer: 0, back: null };
  const has = (fid) => FARMS.includes(fid);
  const farm = () => S.farms.features.find((f) => f.properties.id === st.fid).properties;
  const num = (x, d = 0) => (x == null ? "—" : x.toLocaleString("zh-TW", { maximumFractionDigits: d, minimumFractionDigits: d }));

  // ---------------------------------------------------------------- 入口
  class Control {
    onAdd() {
      const b = (st.ctrl = document.createElement("button"));
      b.type = "button";
      b.className = "maplibregl-ctrl v3-open";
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
    if (st.fid) st.ctrl.textContent = `3D 檢視・${farm().name}`;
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
        <div class="v3-title v3-box"><b></b><small>3D 風場示意</small></div>
        <div class="v3-seg v3-box"><button type="button" class="v3-back">2D 地圖</button><button type="button" aria-pressed="true">3D 檢視</button></div>
        <div class="v3-compass v3-box" title="N＝北方；黃色箭頭＝風吹去的方向"><svg viewBox="-26 -26 52 52" width="50" height="50" aria-hidden="true">
          <circle r="14" fill="none" stroke="#474747"/><g class="n"><path d="M0-14 3-19H-3Z" fill="#dc3c3d"/><text y="-19.5" text-anchor="middle">N</text></g>
          <g class="w"><path d="M0 10V-3" stroke="#ffe08a" stroke-width="2.5"/><path d="M0-11 5-2H-5Z" fill="#ffe08a"/></g></svg></div>
      </header>
      <div class="v3-bottom">
        <p class="v3-note v3-box"></p>
        <div class="v3-side">
          <div class="v3-card v3-box"></div>
          <div class="v3-seg v3-views v3-box" role="group" aria-label="視角">${Object.entries(VIEWS).map(([k, v]) => `<button type="button" data-view="${k}">${v}</button>`).join("")}</div>
        </div>
      </div>`;
    document.body.append(el);
    el.querySelector(".v3-back").addEventListener("click", close);
    el.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));
    el.querySelector(".v3-card").addEventListener("click", (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "close") st.scene?.select(null);
      if (act === "fly" && st.sel) { if (st.view !== "under") st.view = null; st.scene.focus(st.sel.id); render(); inset(true); }
    });
    document.addEventListener("keydown", (e) => {
      if (!st.open) return;
      if (e.key === "Escape") return close();
      if (e.key !== "Tab") return;
      // 焦點留在 3D 畫面裡，不要跑到底下的地圖
      const f = [...el.querySelectorAll("button")].filter((b) => b.offsetParent), i = f.indexOf(document.activeElement);
      if (i < 0 || (e.shiftKey ? i === 0 : i === f.length - 1)) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
    });
    document.addEventListener("visibilitychange", () => { if (st.open) document.hidden ? st.scene?.stop() : st.scene?.start(); });
    Met.onUpdate(() => setTimeout(() => { if (st.open) sync(); })); // 等 Power 先算完新的發電量
    new ResizeObserver(() => inset()).observe(el.querySelector(".v3-bottom"));
  }
  const message = (t) => { const m = st.el.querySelector(".v3-msg"); m.hidden = !t; m.textContent = t || ""; };

  function sceneData(fid) {
    const p = farm(), pw = Power.farm(fid), grid = S.grid.features.filter((f) => f.properties.farm_id === fid);
    return {
      turbines: S.turbines.features.filter((f) => f.properties.farm === p.name).map((f) => ({ id: f.properties.id, coord: f.geometry.coordinates })),
      cables: S.cables.features.filter((f) => f.properties.farm_id === fid && f.properties.kind === "array").map((f) => f.geometry.coordinates),
      oss: grid.find((f) => f.properties.kind === "oss").geometry.coordinates,
      route: grid.find((f) => f.properties.kind === "route").geometry.coordinates,
      ring: S.farms.features.find((f) => f.properties.id === fid).geometry.coordinates[0],
      model: pw.models[0], foundation: FOUNDATION[fid], gridName: pw.gridName,
    };
  }

  async function open(fid) {
    if (!has(fid) || st.open) return;
    if (!st.el) build();
    st.fid = fid; st.open = true; st.sel = null; st.view = "oss";
    st.back = document.activeElement;
    $("#tooltip").hidden = true;
    st.el.hidden = false;
    st.el.setAttribute("aria-label", `${farm().name} 3D 檢視`);
    st.el.querySelector(".v3-title b").textContent = farm().name;
    st.el.querySelector(".v3-back").focus({ preventScroll: true });
    // 蓋住地圖時停掉底下的動畫，省電
    Flow.setVisible(false); Power.setVisible(false);
    st.timer = setInterval(sync, 5000);
    render();
    try {
      if (!st.scene) {
        message("3D 畫面載入中…");
        const mod = await import("./farm3d-scene.js");
        st.big = mod.BIG_SCALE;
        await new Promise((r) => setTimeout(r, 30)); // 先讓「載入中」畫出來
        st.scene = mod.createScene(st.el.querySelector(".v3-stage"), sceneData(fid), {
          quality: S.cfg.view3d?.quality ?? "auto", mobile: MOBILE.matches || TOUCH,
          onSelect: (t) => { st.sel = t; render(); },
        });
        st.scene.onLost = () => message("顯示卡中斷了 3D 畫面，請回 2D 地圖後重新整理網頁");
        const n = st.el.querySelector(".v3-compass .n"), w = st.el.querySelector(".v3-compass .w");
        st.scene.onFrame = (a) => { // a＝鏡頭在目標的哪個方位；羅盤跟著轉
          const deg = (a * 180) / Math.PI;
          n.setAttribute("transform", `rotate(${deg.toFixed(1)})`);
          w.setAttribute("transform", `rotate(${(deg + (wind().wd ?? 45) + 180).toFixed(1)})`);
        };
      }
      if (!st.open) return; // 載入途中就按了返回
      st.scene.select(null);
      sync(); inset();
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
    clearInterval(st.timer);
    st.scene?.stop();
    st.el.hidden = true;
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
  function sync() { st.scene?.setWind(wind()); render(); }

  function render() {
    if (!st.el) return;
    st.el.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === st.view)));
    const big = st.view === "farm" || st.view === "under";
    st.el.querySelector(".v3-note").textContent = [
      big ? `設備放大 ${st.big || 2.5} 倍` : "風機間距與大小照實際比例（輪轂高度為假設）",
      st.view === "under" ? `水深取約 ${FOUNDATION[st.fid].depth} m，基礎細部、海纜線位為示意` : "變電站外型、基礎為示意",
      "葉片轉動依風速示意，不是各機實際狀態",
    ].join("・");
    // 內容沒變就不重畫，焦點才不會跑掉
    const card = st.el.querySelector(".v3-card"), html = st.sel ? pickHtml() : farmHtml();
    if (html !== st.html) card.innerHTML = st.html = html;
  }
  // 手機的面板佔很大一塊：告訴場景哪裡被蓋住，把風機移到露出的部分
  function inset(force) {
    if (!st.open || !st.scene) return;
    if (st.sel && st.view && force !== true) return; // 點選時卡片變高，不要把剛點的風機推出畫面；「飛到這裡」才重新置中
    const land = LANDSCAPE.matches, side = st.el.querySelector(".v3-side"), bottom = st.el.querySelector(".v3-bottom");
    st.scene.setInset(land ? side.offsetWidth : 0, MOBILE.matches && !land ? bottom.offsetHeight : 0);
  }
  const row = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
  function farmHtml() {
    const p = farm(), n = Power.status().now[st.fid] || {}, rt = Power.status().rt, pw = Power.farm(st.fid), w = wind();
    const src = n.src === "taipower" ? `台電 ${esc(rt.slice(11, 16))}` : n.src === "estimate" ? "依風速推估，非實測" : "等資料";
    const mw = n.src === "taipower" ? num(n.mw, 1) : n.src === "estimate" ? num(n.mw) : "—";
    return `<small>整場發電・${src}</small>
      <p class="v3-mw"><b>${mw}</b> MW${mw !== "—" && p.capacity_mw ? `<small>裝置容量的 ${num((n.mw / p.capacity_mw) * 100)}%</small>` : ""}</p>
      <dl class="v3-farm">${row("風機", pw.units.map(([m, k]) => `${k} 支 ${esc(m)}`).join("、"))}${row("併網點", esc(pw.gridName))}
      ${row("風（預報）", w.wd == null ? "沒有資料，畫面假設東北風" : `${Met.dirName(w.wd)}${w.v == null ? "" : `・100 m 高 ${num(w.v, 1)} m/s`}`)}</dl>
      <p class="v3-hint">點風機或變電站看資料；拖曳旋轉、滾輪或雙指縮放</p>`;
  }
  function pickHtml() {
    const head = (t) => `<div class="v3-head"><b>${t}</b><button type="button" data-act="close" aria-label="關閉">✕</button></div>`;
    const fly = `<button type="button" class="v3-fly" data-act="fly">飛到這裡</button>`;
    if (st.sel.kind === "oss") {
      const o = S.grid.features.find((f) => f.properties.kind === "oss" && f.properties.farm_id === st.fid).properties;
      return head("海上變電站") + `<dl>${row("位置依據", esc(Power.ossBasis(o.basis)))}${row("送往", esc(Power.farm(st.fid).gridName))}${row("外型", "通用示意，非實際樣貌")}</dl>${fly}`;
    }
    const t = S.turbines.features.find((f) => f.properties.farm === farm().name && f.properties.id === st.sel.id).properties;
    const m = Power.farm(st.fid).models[0];
    return head(`風機 ${esc(t.id)}`) + `<dl>${row("機型", `${esc(m.name)}・${num(m.rated_kw / 1000, m.rated_kw % 1000 ? 1 : 0)} MW`)}${row("轉子直徑", `${num(m.rotor_m)} m`)}${row("水下基礎", FOUNDATION[st.fid].text)}${row("座標", esc(t.dms))}${row("座標出處", esc(t.source_notice))}</dl>
      <p class="v3-hint">台電只公布整場發電量，沒有單支風機的資料</p>${fly}`;
  }

  return { Control, select, open, close, has, scene: () => st.scene };
})();
