// 風場衛星影像：GitHub Actions 每天用 tools/build_sat.py 挑好、裁好的 Sentinel-2 灰階圖（sat/index.json）。
// 點風場後，地圖左上角出現衛星 icon，點一下展開或收合面板；按「疊上地圖」就把圖放在風場、風機、海纜圖層底下。
// 圖是幾天到幾週前拍的：圖上的船是拍攝當時的，和現在的 AIS 船位無關，所以拍攝日期顯示在最前面。
const Sat = (() => {
  const SRC = "sat-img", LAYER = "sat-img";
  const QUALITY = { clear: "清晰", partial: "有雲或反光", unknown: "未分級" };
  const st = { idx: null, fid: null, i: 0, shown: false, on: true, opacity: 0.9, hooks: {}, open: false, box: null, btn: null, el: null };

  const farm = (fid) => st.idx?.farms?.[fid];
  const tpe = (iso) => new Date(iso).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const md = (iso) => new Date(iso).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric" });
  const age = (iso) => {
    const d = Math.floor((Date.now() - new Date(iso)) / 86400000);
    return d <= 0 ? "今天" : `${d} 天前`;
  };

  async function start(hooks) {
    st.hooks = hooks || {};
    try {
      const r = await fetch("sat/index.json", { cache: "no-cache" });
      if (r.ok) st.idx = await r.json();
    } catch { /* 沒有衛星圖時整個功能隱藏 */ }
    if (st.fid) select(st.fid);
  }

  // 風場提示框裡的一行
  function tipHtml(fid) {
    const f = farm(fid);
    if (!f) return "";
    const im = f.images[f.default];
    return `<span class="sat-tip"><br>衛星影像：${md(im.time)}（${age(im.time)}，${QUALITY[im.quality] || im.quality}）・點風場後按衛星 icon 可疊圖</span>`;
  }

  function select(fid) {
    st.fid = fid;
    const f = farm(fid);
    if (!f) { if (!st.shown) render(); return; }
    st.i = f.default;
    if (st.shown) apply(false);
    render();
  }

  function apply(fit) {
    const f = farm(st.fid), im = f && f.images[st.i];
    if (!im || typeof map === "undefined") return;
    const src = map.getSource(SRC);
    if (src) src.updateImage({ url: im.file, coordinates: f.coords });
    else {
      map.addSource(SRC, { type: "image", url: im.file, coordinates: f.coords });
      map.addLayer({ id: LAYER, type: "raster", source: SRC, paint: { "raster-opacity": st.opacity, "raster-fade-duration": 0 } },
        map.getLayer("flow-bg") ? "flow-bg" : "lanes-fill");
    }
    map.setLayoutProperty(LAYER, "visibility", st.on ? "visible" : "none");
    if (!st.shown) { st.shown = true; st.hooks.onShow?.(); }
    if (fit) {
      const c = f.coords;
      map.fitBounds([c[3], c[1]], { padding: sheetPad(MOBILE.matches ? 16 : 40), maxZoom: 13 });
    }
  }

  function hide() {
    if (typeof map !== "undefined" && map.getLayer(LAYER)) {
      map.removeLayer(LAYER); map.removeSource(SRC);
    }
    if (st.shown) { st.shown = false; st.hooks.onHide?.(); }
  }

  // 展開／收合只影響面板，疊在地圖上的圖不動（移除要按「移除疊圖」）
  function toggle(open) {
    st.open = open;
    render();
    if (!open) st.btn.focus({ preventScroll: true });
  }

  function render() {
    const el = st.el;
    if (!el) return;
    const f = farm(st.fid);
    st.box.hidden = !f;
    if (!f) return;
    const label = `衛星影像・${f.name}${st.shown ? "（已疊上地圖）" : ""}`;
    st.btn.title = label; st.btn.setAttribute("aria-label", label);
    st.btn.setAttribute("aria-expanded", String(st.open));
    st.btn.classList.toggle("on", st.shown);
    el.hidden = !st.open;
    if (!st.open) return;
    const im = f.images[st.i];
    el.innerHTML = `
      <div class="sat-head"><b>衛星影像・${esc(f.name)}</b><button type="button" class="sat-x" aria-label="收合衛星影像面板" title="收合">▲</button></div>
      <div class="sat-when">拍攝 ${tpe(im.time)}（${age(im.time)}）</div>
      <div class="sat-dates">${f.images.map((x, i) =>
        `<button type="button" data-i="${i}" aria-pressed="${i === st.i}" class="q-${x.quality}">${md(x.time)}<small>${QUALITY[x.quality] || x.quality}</small></button>`).join("")}</div>
      <div class="sat-row">
        <button type="button" class="sat-toggle">${st.shown ? "移除疊圖" : "疊上地圖"}</button>
        <label class="sat-op" ${st.shown ? "" : "hidden"}>透明度<input type="range" min="0.2" max="1" step="0.05" value="${st.opacity}"></label>
      </div>
      <div class="sat-note">${f.scored_by ? `沒有風機點位，依鄰近的${esc(f.scored_by)}分級。` : ""}圖上的船是拍攝當時的，和現在的 AIS 無關。${esc(st.idx.attribution)}</div>`;
    el.querySelector(".sat-x").onclick = () => toggle(false);
    el.querySelector(".sat-toggle").onclick = () => { if (st.shown) hide(); else apply(true); render(); };
    el.querySelectorAll(".sat-dates button").forEach((b) => (b.onclick = () => { st.i = +b.dataset.i; apply(!st.shown); render(); }));
    const r = el.querySelector(".sat-op input");
    r.oninput = () => { st.opacity = +r.value; if (map.getLayer(LAYER)) map.setPaintProperty(LAYER, "raster-opacity", st.opacity); };
  }

  // 圖層選單的「衛星影像」開關
  function setVisible(on) {
    st.on = on;
    if (typeof map !== "undefined" && map.getLayer(LAYER)) map.setLayoutProperty(LAYER, "visibility", on ? "visible" : "none");
  }

  class Control {
    onAdd() {
      const box = (st.box = document.createElement("div"));
      box.className = "maplibregl-ctrl sat-ctl";
      box.hidden = true;
      box.innerHTML = `<button type="button" class="map-ico sat-open" aria-controls="sat-panel" aria-expanded="false">
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
          <g transform="rotate(45 12 11)"><rect x="9.5" y="7.5" width="5" height="7" rx="1"/><path d="M1.5 8.5h5.5v5H1.5zM17 8.5h5.5v5H17zM7 11h2.5M14.5 11H17M4.2 8.5v5M19.8 8.5v5"/></g>
          <path d="M5 17.5A3 3 0 0 0 6.5 19M2.5 18.5A6 6 0 0 0 5.5 21.5"/></svg></button>
        <div id="sat-panel" class="sat-panel" hidden></div>`;
      st.btn = box.querySelector(".sat-open"); st.el = box.querySelector(".sat-panel");
      st.btn.addEventListener("click", () => toggle(!st.open));
      // 面板上的操作不要拖動或點到地圖
      for (const t of ["pointerdown", "wheel", "dblclick", "touchstart"]) box.addEventListener(t, (e) => e.stopPropagation(), { passive: true });
      render();
      return box;
    }
    onRemove() { st.box.remove(); }
  }

  return { start, tipHtml, select, setVisible, Control, shown: () => st.shown };
})();
