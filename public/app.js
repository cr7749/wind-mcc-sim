// 台灣離岸風場 MCC（DEMO）
// 瀏覽器直接連 Open Waters 匿名串流；風場 GeoJSON 由本機伺服器提供。
"use strict";

const $ = (s) => document.querySelector(s);
const CSS = getComputedStyle(document.documentElement);
const cssVar = (n) => CSS.getPropertyValue(n).trim();
// 手機版：窄螢幕，或手機轉橫式（矮、沒有滑鼠）。字串要和 style.css 的 @media 一致
const MOBILE = matchMedia("(max-width: 760px), (max-height: 520px) and (hover: none)");
// 手機橫式：抽屜改成蓋在地圖左側
const LANDSCAPE = matchMedia("(max-height: 520px) and (orientation: landscape) and (hover: none)");
const TOUCH = matchMedia("(hover: none)").matches;

// ------------------------------------------------------------------ 船型分類
// 地圖上的點是「所有配對都要分得開」的情境，依 dataviz 規則最多 3 色，其餘併入灰色「其他」。
const CABLE_COLOR = cssVar("--cable");
const POTENTIAL_COLOR = "#6fd3c2"; // 潛力場址（青綠，和風場的紫、廊道的金分開）
const SAT_TURBINE = "#d9b98c"; // 衛星影像偵測的風機（非官方座標）
const SHIP_CATS = {
  merchant: { label: "商船（貨／油輪）", color: cssVar("--ship-merchant") },
  fishing: { label: "漁船", color: cssVar("--ship-fishing") },
  work: { label: "工作船（含風電船、拖船）", color: cssVar("--ship-work") },
  other: { label: "其他／未知", color: cssVar("--ship-other") },
};
function shipCat(t) {
  if (t == null) return "other";
  if (t >= 70 && t <= 89) return "merchant";
  if (t === 30) return "fishing";
  if ([31, 32, 33, 34, 50, 51, 52, 53, 54, 55, 58].includes(t)) return "work";
  return "other";
}
function shipTypeName(t) {
  if (t == null) return "未知";
  const exact = {
    30: "漁船", 31: "拖帶", 32: "拖帶（大型）", 33: "疏濬／水下作業", 34: "潛水作業", 35: "軍事",
    36: "帆船", 37: "遊艇", 50: "引水船", 51: "搜救船", 52: "拖船", 53: "港勤船", 54: "防污染船",
    55: "執法船", 58: "醫療船", 59: "特種船",
  };
  if (exact[t]) return `${exact[t]}（${t}）`;
  const ranges = [[20, 29, "地效翼船"], [40, 49, "高速船"], [60, 69, "客船"], [70, 79, "貨船"], [80, 89, "油輪"], [90, 99, "其他"]];
  for (const [a, b, n] of ranges) if (t >= a && t <= b) return `${n}（${t}）`;
  return `代碼 ${t}`;
}
// 風電船的船種：先查名冊（data/vessels.json，依公告與公開報導），名冊沒有才推測；兩種都認不出來就只用 AIS 的船型
const SHIP_KINDS = {
  ctv: "人員運輸船（CTV）", sov: "風場運維母船（SOV）", install: "風機安裝船", cable: "佈纜船",
  lift: "重吊船", heavy: "拋石船", dredge: "挖泥船", csv: "離岸工程船", work: "離岸支援船", barge: "駁船",
};
const Roster = {
  byMmsi: new Map(), byImo: new Map(), sources: {},
  init(d) {
    this.sources = d.sources;
    for (const s of d.ships) {
      for (const m of s.mmsi) this.byMmsi.set(m, s);
      if (s.imo) this.byImo.set(s.imo, s);
    }
  },
  // MMSI 換船籍會變、舊號碼也可能給別艘用，所以 IMO 對不上就不算
  find(v) {
    const s = this.byMmsi.get(v.mmsi);
    if (s && !(s.imo && v.imo && s.imo !== v.imo)) return s;
    return (v.imo && this.byImo.get(v.imo)) || null;
  },
};
// 推測從嚴：只看進過風場的船。拖船和 CTV 大小相近，所以自報拖船的還要跑得比拖船快才算
function guessKind(v) {
  const t = v.type, L = v.length, B = v.beam;
  if (shipCat(t) === "merchant" || t === 30 || (t >= 35 && t <= 37) || [50, 51, 54, 55, 58].includes(t) || (t >= 60 && t <= 69)) return null;
  if (/\bCTV\b/i.test(v.name)) return "ctv";
  if (/\bC?SOV\b/i.test(v.name)) return "sov";
  if (!v.beenIn || !L || !B) return null;
  if (L >= 15 && L <= 35 && B >= 6.5 && L / B <= 3.8 && (![31, 32, 52].includes(t) || v.fast >= 2)) return "ctv";
  if (t != null && L >= 60 && L <= 130 && B >= 14 && B <= 32) return "work";
  return null;
}
function shipKind(v) {
  const s = Roster.find(v);
  if (s) return { kind: s.kind, label: SHIP_KINDS[s.kind], ship: s };
  const k = guessKind(v);
  return k && { kind: k, label: `可能是${SHIP_KINDS[k]}`, ship: null };
}
// 船的長寬：名冊有就用名冊。AIS 是船上自己填的，有的長寬填反、有的把伸出船外的吊臂也算進去
function shipSize(v) {
  const s = shipKind(v)?.ship;
  return s?.len ? { len: s.len, beam: s.beam || v.beam, listed: true } : { len: v.length, beam: v.beam || s?.beam, listed: false };
}
const catOf = (v) => (shipKind(v) ? "work" : shipCat(v.type));
const kindLabel = (v) => shipKind(v)?.label || SHIP_CATS[shipCat(v.type)].label;
// 船種是怎麼認出來的（HTML）；商船、漁船直接看 AIS 船型，不用說明
function kindBasis(v) {
  const k = shipKind(v);
  if (!k) return ["merchant", "fishing"].includes(shipCat(v.type)) ? "" : "船種依據・認不出風電船種，只有 AIS 船型";
  if (!k.ship) return "船種依據・名冊沒有這艘，依船名、大小和進出風場的情形推測，可能不準";
  const src = Roster.sources[k.ship.src[0]];
  return `船種依據・名冊：${esc(k.ship.stated)}<br><a href="${esc(src.url)}" target="_blank" rel="noopener">${esc(src.title)}</a>`;
}
const NAV_STATUS = ["航行中（使用引擎）", "錨泊", "失去控制", "操縱受限", "吃水受限", "繫泊", "擱淺",
  "從事捕魚", "航行中（帆）", "保留", "保留", "拖帶中（後）", "推頂／併帶", "保留", "AIS-SART", "未定義"];

// ------------------------------------------------------------------ 事件
const EVENT_KINDS = {
  enter: { label: "進入風場", sev: "info", group: "farm" },
  exit: { label: "離開風場", sev: "info", group: "farm" },
  loiter: { label: "風場內低速", sev: "warning", group: "loiter" },
  lost: { label: "訊號中斷", sev: "serious", group: "signal" },
  regained: { label: "訊號恢復", sev: "good", group: "signal" },
  up: { label: "上游連線", sev: "good", group: "upstream" },
  blip: { label: "短暫斷線", sev: "info", group: "upstream" },
  stale: { label: "上游無資料", sev: "warning", group: "upstream" },
  down: { label: "上游中斷", sev: "critical", group: "upstream" },
  error: { label: "上游錯誤", sev: "critical", group: "upstream" },
  fail: { label: "連不上", sev: "critical", group: "upstream" },
  met_wave: { label: "波高超標", sev: "warning", group: "met" },
  met_wind: { label: "風速超標", sev: "warning", group: "met" },
  met_thunder: { label: "雷雨預報", sev: "serious", group: "met" },
  met_current: { label: "海流超標", sev: "warning", group: "met" },
  met_ok: { label: "海氣象恢復", sev: "good", group: "met" },
  met_err: { label: "海氣象錯誤", sev: "warning", group: "met" },
};
const EVENT_GROUPS = { farm: "進出風場", loiter: "停留／低速", signal: "訊號中斷", upstream: "上游資料源", met: "海氣象" };

// ------------------------------------------------------------------ 狀態
const S = {
  cfg: null,
  farms: null, turbines: null, lanes: null, cables: null,
  areas: [],            // 風場的預先計算幾何
  vessels: new Map(),   // mmsi -> vessel
  atons: new Map(),     // 航標（虛擬浮標等）
  area: null,           // 目前訂閱範圍 key
  subscribedAt: 0,
  lastDataAt: 0,
  recvTimes: [],
  selected: null,
  selectedFarm: null,
  events: [],
  eventFilter: { farm: true, loiter: true, signal: true, upstream: true, met: true },
  attributions: new Set(),
  limits: null,
  dirtyMap: true, dirtyLists: true,
  upstream: "closed",   // closed | connecting | open
  downSince: 0,         // 斷線開始時間（0＝沒有斷線中）
  downLogged: false,    // 這次斷線是否已超過寬限時間並記錄
  staleFired: false,
};

// ------------------------------------------------------------------ 啟動
(async function main() {
  const [cfg, farms, turbines, lanes, cables, grid, power, potential] = await Promise.all(
    ["config.json", "data/windfarms.geojson", "data/turbines.geojson", "data/lanes.geojson", "data/cables.geojson", "data/grid.geojson", "data/power.json", "data/potential.geojson"]
      .map((u) => fetch(u).then((r) => r.json())));
  Object.assign(S, { cfg, farms, turbines, lanes, cables, grid, potential });
  Power.init(power, grid);
  // 名冊抓不到時照樣能用，只是認不出風電船
  try { const r = await fetch("data/vessels.json"); if (r.ok) Roster.init(await r.json()); } catch (e) { console.warn("風電船名冊讀取失敗", e); }
  S.area = cfg.ais.default_area;
  S.areas = farms.features.map((f) => Geo.prepareArea(f, cfg.events.farm_buffer_m));
  buildMap();
  if (!MOBILE.matches) Layout.init();
  // 平板等轉向後從手機版變成桌機版：補上拉把（只做一次）
  MOBILE.addEventListener("change", () => { if (!MOBILE.matches && !S.layoutInit) { S.layoutInit = true; Layout.init(); } });
  S.layoutInit = !MOBILE.matches;
  buildAreaSwitch();
  buildFarmList();
  buildEventFilters();
  buildVesselTools();
  setInterval(tickClock, 1000);
  setInterval(tickChecks, 15000);
  setInterval(flush, 1000);
  tickClock();
  Gate.ready.then(() => Ais.connect()); // 公開網址要先輸入密碼才連 AIS
})();

// ------------------------------------------------------------------ 地圖
let map;
const LAYER_ON = {};
function buildMap() {
  const ev = S.cfg.events;
  map = new maplibregl.Map({
    container: "map",
    center: S.cfg.map.center,
    zoom: S.cfg.map.zoom,
    attributionControl: false,
    style: {
      version: 8,
      sources: {
        // CARTO 的免費底圖已改為需要 API key（只回「API KEY REQUIRED」圖），改用不需 key 的 Esri 深灰底圖
        basemap: {
          type: "raster", tileSize: 256, maxzoom: 16,
          tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"],
          attribution: '底圖 © <a href="https://www.esri.com" target="_blank">Esri</a>, HERE, Garmin, © OpenStreetMap contributors',
        },
        seamark: {
          type: "raster", tileSize: 256, minzoom: 6, maxzoom: 18,
          tiles: ["https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png"],
          attribution: '海事標誌 © <a href="https://www.openseamap.org" target="_blank">OpenSeaMap</a> contributors',
        },
        gebco: {
          type: "raster", tileSize: 256,
          tiles: ["https://wms.gebco.net/mapserv?service=WMS&version=1.3.0&request=GetMap&layers=GEBCO_LATEST&styles=&crs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png"],
          attribution: '水深 © <a href="https://www.gebco.net" target="_blank">GEBCO Compilation Group, GEBCO Grid</a>',
        },
        farms: { type: "geojson", data: S.farms },
        cables: { type: "geojson", data: S.cables },
        turbines: { type: "geojson", data: S.turbines },
        lanes: { type: "geojson", data: S.lanes },
        potential: { type: "geojson", data: S.potential },
        grid: { type: "geojson", data: S.grid },
        tracks: { type: "geojson", data: fc([]) },
        vessels: { type: "geojson", data: fc([]) },
        atons: { type: "geojson", data: fc([]) },
      },
      layers: [
        { id: "bg", type: "background", paint: { "background-color": "#0b0b0b" } },
        { id: "basemap", type: "raster", source: "basemap" },
        { id: "gebco", type: "raster", source: "gebco", paint: { "raster-opacity": 0.45 }, layout: { visibility: "none" } },
        { id: "seamark", type: "raster", source: "seamark" },
        { id: "lanes-fill", type: "fill", source: "lanes", filter: ["==", ["geometry-type"], "Polygon"],
          paint: { "fill-color": ["match", ["get", "kind"], "lane", "#ffffff", "transparent"], "fill-opacity": 0.04 } },
        { id: "lanes-line", type: "line", source: "lanes", filter: ["==", ["geometry-type"], "Polygon"],
          paint: { "line-color": "#8a8a8a", "line-width": 1, "line-dasharray": [4, 3] } },
        { id: "lanes-report", type: "line", source: "lanes", filter: ["==", ["get", "kind"], "reporting_line"],
          paint: { "line-color": "#c2c2c2", "line-width": 1, "line-opacity": 0.5, "line-dasharray": [1, 3] } },
        // 潛力場址：畫在風場底下，預設關閉
        { id: "potential-fill", type: "fill", source: "potential", layout: { visibility: "none" },
          paint: { "fill-color": POTENTIAL_COLOR, "fill-opacity": 0.06 } },
        { id: "potential-line", type: "line", source: "potential", layout: { visibility: "none" },
          paint: { "line-color": POTENTIAL_COLOR, "line-width": 1, "line-opacity": 0.8, "line-dasharray": [5, 3] } },
        { id: "farms-fill", type: "fill", source: "farms",
          paint: {
            "fill-color": ["match", ["get", "status"], "規劃中", "#9c9c9c", "暫停開發", "#6b6b6b", cssVar("--farm")],
            "fill-opacity": ["match", ["get", "status"], "運轉中", 0.2, "施工中", 0.1, "開發中", 0.08, "暫停開發", 0.04, 0.07],
          } },
        { id: "farms-line-op", type: "line", source: "farms", filter: ["==", ["get", "status"], "運轉中"],
          paint: { "line-color": cssVar("--farm"), "line-width": 1.5 } },
        { id: "farms-line-uc", type: "line", source: "farms", filter: ["==", ["get", "status"], "施工中"],
          paint: { "line-color": cssVar("--farm"), "line-width": 1.5, "line-dasharray": [3, 2] } },
        { id: "farms-line-dv", type: "line", source: "farms", filter: ["==", ["get", "status"], "開發中"],
          paint: { "line-color": cssVar("--farm"), "line-width": 1.5, "line-dasharray": [1, 2] } },
        { id: "farms-line-pl", type: "line", source: "farms", filter: ["==", ["get", "status"], "規劃中"],
          paint: { "line-color": "#9c9c9c", "line-width": 1.5, "line-dasharray": [1, 2] } },
        { id: "farms-line-ps", type: "line", source: "farms", filter: ["==", ["get", "status"], "暫停開發"],
          paint: { "line-color": "#6b6b6b", "line-width": 1, "line-dasharray": [1, 4] } },
        { id: "farms-selected", type: "line", source: "farms", filter: ["==", ["get", "id"], ""],
          paint: { "line-color": "#efefef", "line-width": 2.5 } },
        { id: "cables-corridor", type: "fill", source: "cables", filter: ["==", ["geometry-type"], "Polygon"],
          paint: { "fill-color": CABLE_COLOR, "fill-opacity": 0.08 } },
        { id: "cables-corridor-line", type: "line", source: "cables", filter: ["==", ["geometry-type"], "Polygon"],
          paint: { "line-color": CABLE_COLOR, "line-width": 1, "line-opacity": 0.7, "line-dasharray": [2, 2] } },
        { id: "cables-array", type: "line", source: "cables", filter: ["all", ["==", ["get", "kind"], "array"], ["!=", ["get", "precision"], "schematic"]],
          paint: { "line-color": CABLE_COLOR, "line-opacity": 0.6, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 12, 1.2] } },
        // 示意線（依業者附圖判讀，非實際線位）：虛線
        { id: "cables-array-schematic", type: "line", source: "cables", filter: ["all", ["==", ["get", "kind"], "array"], ["==", ["get", "precision"], "schematic"]],
          paint: { "line-color": CABLE_COLOR, "line-opacity": 0.6, "line-dasharray": [2, 2],
            "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 12, 1.2] } },
        { id: "cables-export", type: "line", source: "cables", filter: ["all", ["==", ["get", "kind"], "export"], ["!=", ["get", "precision"], "schematic"]],
          paint: { "line-color": CABLE_COLOR, "line-opacity": 0.9, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1.2, 12, 2.5] } },
        { id: "cables-export-schematic", type: "line", source: "cables", filter: ["all", ["==", ["get", "kind"], "export"], ["==", ["get", "precision"], "schematic"]],
          paint: { "line-color": CABLE_COLOR, "line-opacity": 0.9, "line-dasharray": [3, 1.5],
            "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.8, 12, 2] } },
        { id: "turbines", type: "circle", source: "turbines",
          paint: { "circle-color": ["match", ["get", "precision"], "satellite_detected", SAT_TURBINE, "#c2c2c2"],
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 1.2, 12, 3.5], "circle-opacity": 0.8 } },
        ...Power.layers(),
        { id: "tracks", type: "line", source: "tracks",
          paint: { "line-color": ["get", "color"], "line-width": 1.5, "line-opacity": 0.45 } },
        { id: "atons", type: "circle", source: "atons",
          paint: { "circle-radius": 4, "circle-color": "transparent", "circle-stroke-color": "#fbb315", "circle-stroke-width": 1.5 } },
        { id: "vessels-still", type: "circle", source: "vessels", filter: ["!", ["get", "moving"]],
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 3, 13, 5],
            "circle-color": ["get", "color"], "circle-opacity": ["case", ["get", "stale"], 0.35, 0.95],
            "circle-stroke-color": "#191919", "circle-stroke-width": 1,
          } },
        { id: "vessels-moving", type: "symbol", source: "vessels", filter: ["get", "moving"],
          layout: {
            "icon-image": "arrow", "icon-size": ["interpolate", ["linear"], ["zoom"], 8, 0.45, 13, 0.8],
            "icon-rotate": ["get", "cog"], "icon-rotation-alignment": "map",
            "icon-allow-overlap": true, "icon-ignore-placement": true,
          },
          paint: { "icon-color": ["get", "color"], "icon-opacity": ["case", ["get", "stale"], 0.35, 1], "icon-halo-color": "#191919", "icon-halo-width": 1 } },
        { id: "vessel-selected", type: "circle", source: "vessels", filter: ["==", ["get", "mmsi"], -1],
          paint: { "circle-radius": 12, "circle-color": "transparent", "circle-stroke-color": "#efefef", "circle-stroke-width": 2 } },
      ],
    },
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
  map.addControl(new LayerControl(), "top-right");
  map.addControl(new Farm3D.Control(), "top-left");
  map.addControl(new Sat.Control(), "top-left");
  map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
  // 聲明、資料來源（含圖資版權）、推估說明都收進右下角的「ⓘ」按鈕
  map.addControl(new AboutControl(), "bottom-right");
  map.on("load", () => {
    map.addImage("arrow", arrowImage(), { sdf: true }); S.dirtyMap = true;
    Met.start();
    Power.start();
    Flow.start();
    Cur.start();
    // 疊上衛星圖時先停掉風場流線、收起海氣象標記與海流箭頭，免得畫面太亂；移除疊圖後照圖層開關恢復
    // 風場底色也先淡掉（只留邊框），不然會蓋暗衛星圖
    // 風機改畫成空心紅圈，圈中間露出衛星圖上真正的風機亮點，方便對照
    const keep = {
      "farms-fill": { "fill-opacity": 0.02 },
      turbines: { "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": "#ff5a5a", "circle-stroke-width": 1.2,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 1.5, 11, 2.5, 13, 6, 14, 9], "circle-opacity": 1 },
    };
    const orig = {};
    for (const [l, ps] of Object.entries(keep)) for (const k of Object.keys(ps)) orig[l + "|" + k] = map.getPaintProperty(l, k);
    const paint = (vals) => { for (const [l, ps] of Object.entries(keep)) for (const k of Object.keys(ps)) map.setPaintProperty(l, k, vals(l, k)); };
    Sat.start({
      onShow: () => { Flow.setVisible(false); Met.setVisible(false); Cur.setVisible(false); paint((l, k) => keep[l][k]); },
      onHide: () => {
        Flow.setVisible(LAYER_ON["風場流線"] !== false); Met.setVisible(LAYER_ON["海氣象"] !== false);
        Cur.setVisible(LAYER_ON["海流"] !== false);
        paint((l, k) => orig[l + "|" + k]);
      },
    });
  });
  map.on("moveend", () => { if ($("#vessel-sort").value === "distance") S.dirtyLists = true; });

  // 圖層開關
  const groups = [
    ["底圖", ["basemap"], true], ["海事標誌", ["seamark"], true], ["水深", ["gebco"], false],
    ["風場", ["farms-fill", "farms-line-op", "farms-line-uc", "farms-line-dv", "farms-line-pl", "farms-line-ps", "farms-selected"], true],
    ["風機", ["turbines"], true],
    ["海纜", ["cables-corridor", "cables-corridor-line", "cables-array", "cables-array-schematic", "cables-export", "cables-export-schematic"], true], ["航道", ["lanes-fill", "lanes-line", "lanes-report"], true],
    ["AIS", ["vessels-still", "vessels-moving", "vessel-selected", "atons"], true], ["航跡", ["tracks"], true],
    ["海氣象", (on) => Met.setVisible(on), true],
    ["風場流線", (on) => Flow.setVisible(on), true],
    ["海流", (on) => Cur.setVisible(on), true],
    ["衛星影像", (on) => Sat.setVisible(on), true],
    ["電力流向", (on) => Power.setVisible(on), true],
    ["併網點", ["grid-points"], true],
    ["共同廊道（規劃）", ["corridors-fill", "corridors-lane", "corridors-line", "corridors-boundary"], false],
    ["潛力場址", ["potential-fill", "potential-line"], false],
  ];
  const box = $("#layer-toggles");
  for (const [label, ids, on] of groups) {
    const l = document.createElement("label");
    l.innerHTML = `<input type="checkbox" ${on ? "checked" : ""}> ${label}`;
    LAYER_ON[label] = on;
    l.querySelector("input").addEventListener("change", (e) => {
      LAYER_ON[label] = e.target.checked;
      if (typeof ids === "function") return ids(e.target.checked);
      for (const id of ids) map.setLayoutProperty(id, "visibility", e.target.checked ? "visible" : "none");
    });
    box.append(l);
  }
  $("#legend").innerHTML =
    Object.values(SHIP_CATS).map((c) => `<div><i class="sw arrow" style="background:${c.color}"></i>${c.label}</div>`).join("") +
    `<div><i class="sw dot" style="background:#9c9c9c"></i>圓點＝靜止或無航向；箭頭＝依 COG 旋轉</div>
     <div><i class="sw" style="background:${cssVar("--farm")};opacity:.5"></i>風場（實線運轉中／虛線施工中／紫點線開發中／灰點線規劃中／深灰疏點線暫停開發）</div>
     <div><i class="sw dot" style="background:#c2c2c2"></i>風機（官方座標，或由海纜端點推得）</div>
     <div><i class="sw dot" style="background:${SAT_TURBINE}"></i>風機（衛星影像偵測，非官方座標；彰芳、西島）</div>
     <div><i class="sw" style="background:${CABLE_COLOR}"></i>海纜（粗線輸出／細線陣列／細虛線為依業者附圖判讀的示意線／虛框為只有公告範圍的海纜路廊）</div>
     <div><i class="sw dot" style="border:1.5px solid #fbb315"></i>AIS 航標（虛擬浮標等）</div>
     <div><i class="sw met"></i>海氣象：風場中心的風速（m/s，箭頭為順風方向）與波高（m），黃框＝超過門檻，≋＝海流超過門檻（節），⚡＝模式預報雷雨</div>
     <div><i class="sw flow"></i>風場流線：線條順著 10 m 風向流動，底色與線條越亮風越強（0～20 m/s）</div>
     <div><i class="sw cur"></i>海流：箭頭指向海流「流往」的方向，越長越亮流越快（含潮流，約每 10 km 一支）；滑過箭頭看節數</div>
     <div><i class="sw pw"></i>電力流向：風場 → 輸出海纜 → 上岸點 → 併網點，脈搏越密越亮、線越粗＝發電越多（MW），併網點的波紋＝有電接入。實線＝併網點有出處；虛線＝推估。發電量用台電即時資料（本機版約 10 分鐘、GitHub Pages 版約 30 分鐘更新）或推估</div>
     <div><i class="sw dot" style="background:${Power.color};border:1px solid #efefef"></i>併網點（台電變電所，只列有公開文件提到的 8 處）：圓越大＝目前接入的發電越多</div>
     <div><i class="sw" style="background:${Power.color};opacity:.35;outline:1px dashed ${Power.color}"></i>共同廊道（規劃）：台電公告的 10 處離岸風電共同上岸廊道（觀音、竹南、後龍、通霄、房裡、安風、中清、港風、彰化北側、彰化南側），淡色＝廊道範圍、深色條＝各案場（一家開發商一條）、虛線＝竹南分區邊界；圖層預設關閉</div>
     <div><i class="sw" style="background:${POTENTIAL_COLOR};opacity:.35;outline:1px dashed ${POTENTIAL_COLOR}"></i>潛力場址：36 處離岸風電潛力場址（新北到屏東），滑過看公告面積與重疊的風場；圖層預設關閉</div>
     <div><i class="sw sat"></i>衛星影像：點風場後在地圖左上角疊上 Sentinel-2 灰階影像（每天更新挑圖，拍攝日期見面板；圖上的船是拍攝當時的）</div>
     <div class="legend-more">資料來源、推估與精度說明：地圖右下角「ⓘ 聲明」</div>`;

  // 提示框與點選
  const tip = $("#tooltip");
  const hoverLayers = ["vessels-moving", "vessels-still", "atons", "oss-points", "grid-points", "turbines", "cables-export", "cables-export-schematic", "cables-array", "cables-array-schematic", "cables-corridor",
    "power-routes", "power-routes-est", "corridors-lane", "corridors-fill", Cur.layer, "farms-fill", "potential-fill"];
  const tipHtml = (f) => {
    const id = f.layer.id;
    return id === "farms-fill" ? farmTip(f.properties) : id === "atons" ? atonTip(f.properties) : id === "turbines" ? turbineTip(f.properties) : id === Cur.layer ? Cur.tipHtml(f.properties)
      : id === "oss-points" ? Power.ossTip(f.properties) : id === "grid-points" ? Power.gridTip(f.properties) : id.startsWith("power-routes") ? Power.routeTip(f.properties)
      : id.startsWith("corridors") ? Power.corridorTip(f.properties)
      : id === "potential-fill" ? potentialTip(f.properties)
      : id.startsWith("cables") ? cableTip(f.properties) : vesselTip(S.vessels.get(f.properties.mmsi));
  };
  // 重疊時依 hoverLayers 的順序挑（併網點優先於海流箭頭等），不是依畫的先後
  const pick = (fs) => fs.sort((x, y) => hoverLayers.indexOf(x.layer.id) - hoverLayers.indexOf(y.layer.id))[0];
  map.on("mousemove", (e) => {
    if (TOUCH) return;
    const f = pick(map.queryRenderedFeatures(e.point, { layers: hoverLayers.filter((l) => map.getLayer(l)) }));
    map.getCanvas().style.cursor = f ? "pointer" : "";
    if (!f) return (tip.hidden = true);
    tip.innerHTML = tipHtml(f);
    tip.style.left = e.originalEvent.clientX + 14 + "px";
    tip.style.top = e.originalEvent.clientY + 14 + "px";
    tip.hidden = false;
  });
  map.on("mouseout", () => { if (!TOUCH) tip.hidden = true; });
  map.on("click", (e) => {
    // 觸控沒有滑鼠移過：點一下就顯示提示框，並放寬點選範圍（手指比滑鼠粗）
    const r = TOUCH ? 14 : 0;
    const box = [[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]];
    const layers = (TOUCH ? hoverLayers : ["vessels-moving", "vessels-still", "farms-fill"]).filter((l) => map.getLayer(l));
    const f = pick(map.queryRenderedFeatures(box, { layers }));
    if (TOUCH) {
      tip.hidden = !f;
      if (f) {
        tip.innerHTML = tipHtml(f);
        const rect = map.getContainer().getBoundingClientRect();
        const x = Math.min(rect.left + e.point.x + 10, window.innerWidth - tip.offsetWidth - 12);
        tip.style.left = Math.max(12, x) + "px";
        tip.style.top = rect.top + e.point.y + 14 + "px";
      }
    }
    if (!f) return;
    if (f.layer.id === "farms-fill") selectFarm(f.properties.id, false);
    else if (f.layer.id.startsWith("vessels")) selectVessel(f.properties.mmsi, false);
  });
  map.on("movestart", () => { if (TOUCH) tip.hidden = true; });

  buildTabs();
}

// ------------------------------------------------------------------ 圖層按鈕（地圖右上角，點開圖層開關）
class LayerControl {
  onAdd() {
    const c = document.createElement("div");
    c.className = "maplibregl-ctrl maplibregl-ctrl-group";
    c.innerHTML = `<button type="button" class="layer-btn" title="圖層" aria-label="圖層" aria-expanded="false">
      <svg viewBox="0 0 20 20" width="18" height="18"><path d="M10 2 1 7l9 5 9-5-9-5Zm-6.6 8.3L1 11.6l9 5 9-5-2.4-1.3L10 14l-6.6-3.7Z" fill="currentColor"/></svg></button>`;
    const btn = c.querySelector("button"), pop = $("#layer-pop");
    const set = (open) => { pop.hidden = !open; btn.setAttribute("aria-expanded", String(open)); if (open) place(); };
    const place = () => {
      const r = c.getBoundingClientRect();
      pop.style.top = r.top + "px";
      pop.style.right = window.innerWidth - r.left + 8 + "px";
    };
    btn.addEventListener("click", (e) => { e.stopPropagation(); set(pop.hidden); });
    $("#layer-close").addEventListener("click", () => set(false));
    const outside = (e) => { if (!pop.hidden && !pop.contains(e.target) && !c.contains(e.target)) set(false); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("touchstart", outside, { capture: true, passive: true });
    window.addEventListener("resize", () => { if (!pop.hidden) place(); });
    this._c = c;
    return c;
  }
  onRemove() { this._c.remove(); }
}

// 「聲明」按鈕：使用聲明、資料來源、推估與精度，以及逐筆依據都放在這個面板，提示框只留簡短標記
class AboutControl {
  onAdd() {
    const c = document.createElement("div");
    c.className = "maplibregl-ctrl about-ctrl";
    c.innerHTML = `<button type="button" class="about-btn" aria-label="聲明與資料來源" aria-expanded="false" aria-controls="about-pop" title="聲明與資料來源">ⓘ</button>`;
    const btn = c.querySelector("button"), pop = $("#about-pop");
    const set = (open) => {
      if (open) $("#about-detail").innerHTML = aboutDetail();
      pop.hidden = !open; btn.setAttribute("aria-expanded", String(open));
      if (open) place();
    };
    // 桌機貼在按鈕上方；手機版由 CSS 撐滿畫面
    const place = () => {
      if (MOBILE.matches) { pop.style.right = pop.style.bottom = ""; return; }
      const r = btn.getBoundingClientRect();
      pop.style.right = Math.max(8, window.innerWidth - r.right) + "px";
      pop.style.bottom = window.innerHeight - r.top + 6 + "px";
    };
    window.addEventListener("resize", () => { if (!pop.hidden) place(); });
    btn.addEventListener("click", (e) => { e.stopPropagation(); set(pop.hidden); });
    $("#about-close").addEventListener("click", () => set(false));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !pop.hidden) set(false); });
    const outside = (e) => { if (!pop.hidden && !pop.contains(e.target) && !c.contains(e.target)) set(false); };
    document.addEventListener("pointerdown", outside, true);
    this._c = c;
    return c;
  }
  onRemove() { this._c.remove(); }
}

// 逐筆出處：從已載入的資料產生（只用公開資料裡的欄位），收在一個摺疊區塊裡
function aboutDetail() {
  const byFarm = (feats) => {
    const m = new Map();
    for (const f of feats) { const q = f.properties; if (!m.has(q.farm)) m.set(q.farm, new Set()); m.get(q.farm).add(q.source_notice); }
    return [...m].map(([k, v]) => `${esc(k)}：${[...v].map(esc).join("、")}`).join("；");
  };
  const caps = S.farms.features.map((f) => f.properties).filter((p) => p.capacity_source_name)
    .map((p) => `${esc(p.name)}：${esc(p.capacity_source_name)}`).join("；");
  return `<details><summary>逐筆出處</summary><ul>
    <li>風場容量｜${caps}</li>
    <li>風機座標｜${byFarm(S.turbines.features)}</li>
    <li>海纜座標｜${byFarm(S.cables.features)}</li>${Power.aboutHtml()}</ul></details>`;
}

// ------------------------------------------------------------------ 手機版分頁
// 手機抽屜蓋住地圖下半部：飛過去時把抽屜高度當成邊距，讓目標落在露出的上半部
// （不用 map.setPadding，大的常駐邊距在部分手機瀏覽器會讓上半部畫成黑的）
// 橫式時抽屜在左側，改成加在左邊距
function sheetPad(p) {
  const t = document.body.dataset.tab;
  const el = MOBILE.matches && t && t !== "map" ? document.querySelector(`#${t}`) : null;
  if (!el) return { top: p, left: p, right: p, bottom: p };
  return LANDSCAPE.matches ? { top: p, left: p + el.offsetWidth, right: p, bottom: p }
    : { top: p, left: p, right: p, bottom: p + el.offsetHeight };
}
// 抽屜的上緣貼著頂部狀態列（橫式時狀態列高度會變）
function syncTopH() {
  const b = $("#topbar").getBoundingClientRect().bottom;
  document.body.style.setProperty("--top-h", Math.round(b) + "px");
}
function buildTabs() {
  const setTab = (t) => {
    document.body.dataset.tab = t;
    document.querySelectorAll("#tabs button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tab === t)));
    if (t === "events") { S.unseenEvents = 0; renderTabBadge(); }
    $("#tooltip").hidden = true;
  };
  document.querySelectorAll("#tabs button").forEach((b) =>
    b.addEventListener("click", () => setTab(document.body.dataset.tab === b.dataset.tab && b.dataset.tab !== "map" ? "map" : b.dataset.tab)));
  setTab("map");
  syncTopH();
  window.addEventListener("resize", syncTopH);
}
function renderTabBadge() {
  const b = $("#tab-ev-badge");
  if (!b) return;
  b.hidden = !S.unseenEvents;
  b.textContent = S.unseenEvents > 99 ? "99+" : S.unseenEvents;
}

function arrowImage() {
  const n = 40, c = document.createElement("canvas");
  c.width = c.height = n;
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.beginPath();
  g.moveTo(n / 2, 3); g.lineTo(n - 8, n - 5); g.lineTo(n / 2, n - 13); g.lineTo(8, n - 5);
  g.closePath(); g.fill();
  return g.getImageData(0, 0, n, n);
}

const fc = (features) => ({ type: "FeatureCollection", features });

// ------------------------------------------------------------------ Open Waters 連線
const Ais = (() => {
  let ws = null, attempt = 0, timer = null, graceTimer = null, lastClose = "";
  let failCount = 0, failLoggedAt = 0, opened = false;
  const connects = [];
  const graceMs = () => (S.cfg.ais.down_grace_seconds ?? 30) * 1000;

  function connect() {
    clearTimeout(timer);
    // 遵守每分鐘連線次數上限
    const now = Date.now();
    while (connects.length && now - connects[0] > 60000) connects.shift();
    if (connects.length >= S.cfg.ais.max_connects_per_minute) {
      timer = setTimeout(connect, 60000 - (now - connects[0]) + 500);
      return;
    }
    connects.push(now);
    setUpstream("connecting");
    opened = false;
    ws = new WebSocket(S.cfg.ais.url);
    ws.onopen = () => {
      opened = true;
      const tries = failCount;
      failCount = 0; failLoggedAt = 0;
      attempt = 0;
      clearTimeout(graceTimer);
      subscribe(); // 先訂閱再標成已連線，燈號才不會一開始就判成「無資料」
      setUpstream("open");
      if (!S.downSince) addEvent("up", { text: tries ? `連上 Open Waters（前面失敗 ${tries} 次）` : "已連上 Open Waters" });
      else {
        const secs = Math.round((Date.now() - S.downSince) / 1000);
        if (S.downLogged) addEvent("up", { text: `已恢復連線（中斷 ${fmtDur(secs)}）` });
        else addEvent("blip", { text: `${lastClose}，${secs} 秒後自動重連成功` });
      }
      S.downSince = 0;
      S.downLogged = false;
    };
    ws.onmessage = (m) => {
      let d;
      try { d = JSON.parse(m.data); } catch { return; }
      if (d.type === "event") return onAis(d);
      if (d.type === "welcome") { S.limits = d.limits; renderLimits(); return; }
      if (d.type === "error" || d.error) addEvent("error", { text: String(d.message || d.error || JSON.stringify(d)) });
    };
    ws.onclose = (e) => {
      const wasOpen = S.upstream === "open";
      if (!opened) {
        // 連線根本沒建立（瀏覽器只會給 1006，看不到伺服器原因）：第一次失敗就記一筆，之後每 5 分鐘提醒一次
        failCount++;
        // 斷線後的寬限期內不記（由 down 事件處理），首次連線或已判定中斷後才記
        const quiet = S.downSince && !S.downLogged;
        if (!quiet && (!failLoggedAt || Date.now() - failLoggedAt > 300000)) {
          failLoggedAt = Date.now();
          addEvent("fail", { text: `無法連上 Open Waters（代碼 ${e.code}，已試 ${failCount} 次，持續重試）。常見原因：`
            + `同一個網路（同一個對外 IP）已經有 2 條匿名連線在用（其他分頁、手機、本機版）；`
            + `公司或學校網路、防毒或擋廣告外掛封鎖 WebSocket；Open Waters 伺服器正在重新部署。` });
        }
      }
      if (wasOpen && !S.downSince) {
        // 1006 多半是 Open Waters 伺服器重新部署或網路短暫中斷，先安靜重連，
        // 超過寬限時間還沒恢復才記成「上游中斷」。
        S.downSince = Date.now();
        lastClose = e.code === 4000 ? "太久沒資料，主動斷開"
          : `連線被切斷（代碼 ${e.code}${e.reason ? "，" + e.reason : ""}）`;
        graceTimer = setTimeout(() => {
          if (S.upstream === "open" || !S.downSince) return;
          S.downLogged = true;
          addEvent("down", { text: `${lastClose}，${Math.round(graceMs() / 1000)} 秒內沒有恢復，持續重連中` });
          renderUpstream();
        }, graceMs());
      }
      setUpstream("closed");
      const base = S.cfg.ais.reconnect_min_seconds * 2 ** attempt++;
      const delay = Math.min(S.cfg.ais.reconnect_max_seconds, base) * (0.8 + Math.random() * 0.4);
      timer = setTimeout(connect, delay * 1000);
    };
    ws.onerror = () => {}; // onclose 會接手
  }

  // 電腦睡眠喚醒、網路恢復、分頁切回前景時，不等退避計時器，立刻重連
  function kick() {
    if (ws && ws.readyState !== WebSocket.CLOSED) return;
    attempt = 0;
    connect();
  }

  // 已連線但很久沒資料（例如睡眠後連線其實已死）：主動關掉重連
  function restart(reason) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.close(4000, reason);
  }

  function subscribe() {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const [s, w, n, e] = S.cfg.ais.areas[S.area].bbox;
    S.subscribedAt = Date.now();
    S.staleFired = false;
    ws.send(JSON.stringify({ type: "subscribe", bbox: [[s, w, n, e]], snapshot: true }));
  }

  window.addEventListener("online", kick);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) kick(); });

  return { connect, subscribe, restart };
})();

function fmtDur(secs) {
  return secs < 120 ? `${secs} 秒` : `${Math.round(secs / 60)} 分鐘`;
}

function setUpstream(state) {
  S.upstream = state;
  renderUpstream();
}

// ------------------------------------------------------------------ AIS 訊息處理
const POSITION_TYPES = new Set(["PositionReport", "StandardClassBPositionReport", "ExtendedClassBPositionReport", "LongRangeAisBroadcastMessage"]);

function onAis(d) {
  const now = Date.now();
  S.lastDataAt = now;
  S.recvTimes.push(now);
  if (d.attribution) S.attributions.add(d.attribution);
  const msg = d.message || {};
  const t = Date.parse(d.time) || now;
  // 訂閱時重播的快照不觸發事件（只建立初始狀態）
  const live = t >= S.subscribedAt - 60000;

  if (d.msg_type === "AidsToNavigationReport") {
    if (validPos(d.lat, d.lon)) S.atons.set(d.mmsi, { mmsi: d.mmsi, name: (msg.Name || "").trim(), lat: d.lat, lon: d.lon, source: d.source, time: t });
    S.dirtyMap = true;
    return;
  }
  if (d.msg_type === "BaseStationReport" || d.mmsi == null) return;

  let v = S.vessels.get(d.mmsi);
  if (!v) {
    v = { mmsi: d.mmsi, name: "", type: null, track: [], farms: new Map(), live: false, sources: new Set() };
    S.vessels.set(d.mmsi, v);
  }
  v.source = d.source;
  v.station = d.station;
  v.attribution = d.attribution;
  v.sources.add(d.source);
  v.recvAt = now;

  // 靜態資料
  const name = msg.Name || (msg.ReportA && msg.ReportA.Name);
  if (name && name.trim()) v.name = name.trim();
  const type = msg.Type ?? (msg.ReportB && msg.ReportB.ShipType);
  if (type) v.type = type;
  if (msg.CallSign || (msg.ReportB && msg.ReportB.CallSign)) v.callsign = (msg.CallSign || msg.ReportB.CallSign).trim();
  if (msg.ImoNumber) v.imo = msg.ImoNumber;
  if (msg.Destination) v.dest = msg.Destination.trim();
  if (msg.Dimension) {
    v.length = (msg.Dimension.A || 0) + (msg.Dimension.B || 0);
    v.beam = (msg.Dimension.C || 0) + (msg.Dimension.D || 0);
  }

  if (POSITION_TYPES.has(d.msg_type) && validPos(d.lat, d.lon)) {
    if (v.time && t < v.time) return; // 比現有資料舊，略過
    v.lat = d.lat; v.lon = d.lon; v.time = t;
    v.sog = msg.Sog != null && msg.Sog < 102.2 ? msg.Sog : null;
    v.cog = msg.Cog != null && msg.Cog < 360 ? msg.Cog : null;
    v.hdg = msg.TrueHeading != null && msg.TrueHeading < 360 ? msg.TrueHeading : null;
    if (v.hdg != null) v.dir = v.hdg; else if (v.cog != null && v.sog >= 0.5) v.dir = v.cog; // 停下來又沒回報船艏向時沿用
    if (msg.NavigationalStatus != null) v.nav = msg.NavigationalStatus;
    const last = v.track[v.track.length - 1];
    if (!last || last[0] !== d.lon || last[1] !== d.lat) {
      v.track.push([d.lon, d.lat]);
      if (v.track.length > S.cfg.map.track_points) v.track.shift();
    }
    if (live) {
      if (v.lostFired) { addEvent("regained", { vessel: v, text: `${label(v)} 重新收到訊號` }); v.lostFired = false; }
      v.live = true;
    }
    if (v.sog >= 17 && v.sog <= 40) v.fast = (v.fast || 0) + 1;
    updateFarms(v, live);
  }
  S.dirtyMap = S.dirtyLists = true;
}

const validPos = (lat, lon) => typeof lat === "number" && typeof lon === "number" && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

function updateFarms(v, live) {
  const now = new Map();
  for (const a of S.areas) {
    const hit = Geo.hitArea(a, v.lon, v.lat);
    if (hit) now.set(a.feature.properties.id, hit);
  }
  if (live) {
    for (const [id, hit] of now) if (!v.farms.has(id)) addEvent("enter", { vessel: v, farm: id, text: `${label(v)} 進入 ${farmName(id)}${hit.inside ? "" : `（緩衝區，距邊界 ${Math.round(hit.distM)} m）`}` });
    for (const id of v.farms.keys()) if (!now.has(id)) addEvent("exit", { vessel: v, farm: id, text: `${label(v)} 離開 ${farmName(id)}` });
  }
  v.farms = now;
  if ([...now.values()].some((h) => h.inside)) v.beenIn = true;

  // 風場內低速停留
  const slow = v.sog != null && v.sog < S.cfg.events.loiter_sog_kn;
  if (now.size && slow) {
    if (!v.loiterStart) v.loiterStart = v.time;
    const mins = (v.time - v.loiterStart) / 60000;
    if (live && !v.loiterFired && mins >= S.cfg.events.loiter_minutes) {
      v.loiterFired = true;
      addEvent("loiter", { vessel: v, farm: [...now.keys()][0], text: `${label(v)} 在 ${farmName([...now.keys()][0])} 內低速（${v.sog} 節）已 ${Math.round(mins)} 分鐘` });
    }
  } else {
    v.loiterStart = null;
    v.loiterFired = false;
  }
}

// 週期檢查：訊號中斷、上游無資料
function tickChecks() {
  const now = Date.now();
  const lostMs = S.cfg.events.signal_lost_minutes * 60000;
  // 自己斷線時不判斷船的訊號中斷，免得把上游問題誤報成船的問題
  for (const v of S.upstream === "open" ? S.vessels.values() : []) {
    if (!v.live || v.lostFired || !v.time || now - v.time < lostMs) continue;
    const inScope = S.cfg.events.signal_lost_scope === "aoi" ? inAoi(v) : v.farms.size > 0;
    if (!inScope) continue;
    v.lostFired = true;
    addEvent("lost", { vessel: v, text: `${label(v)} 已 ${Math.round((now - v.time) / 60000)} 分鐘沒有更新${v.farms.size ? `（最後在 ${farmName([...v.farms.keys()][0])}）` : ""}` });
  }
  if (S.upstream === "open" && !S.staleFired && now - Math.max(S.lastDataAt, S.subscribedAt) > S.cfg.events.upstream_stale_minutes * 60000) {
    S.staleFired = true;
    addEvent("stale", { text: `已 ${S.cfg.events.upstream_stale_minutes} 分鐘沒有收到任何 AIS 資料，主動重新連線` });
    Ais.restart("no data");
  }
  if (S.staleFired && now - S.lastDataAt < 60000) S.staleFired = false;
  renderUpstream();
  S.dirtyMap = S.dirtyLists = true;
}

function inAoi(v) {
  const [s, w, n, e] = S.cfg.ais.areas[S.area].bbox;
  return v.lat >= s && v.lat <= n && v.lon >= w && v.lon <= e;
}
const isStale = (v) => Date.now() - v.time > S.cfg.events.signal_lost_minutes * 60000;
const label = (v) => (v.name ? `${v.name}（${v.mmsi}）` : `MMSI ${v.mmsi}`);
const farmName = (id) => S.farms.features.find((f) => f.properties.id === id)?.properties.name || id;

// ------------------------------------------------------------------ 畫面更新（每秒最多一次）
function flush() {
  const now = Date.now();
  S.recvTimes = S.recvTimes.filter((t) => now - t < 10000);
  $("#rate").textContent = (S.recvTimes.length / 10).toFixed(1);
  $("#last-data").textContent = S.lastDataAt ? `${fmtTime(S.lastDataAt)}（${ago(S.lastDataAt)}）` : "—";
  if (S.dirtyMap && map && map.isStyleLoaded() && map.hasImage("arrow")) { S.dirtyMap = false; renderMap(); }
  if (S.dirtyLists) { S.dirtyLists = false; renderCounts(); renderFarmCounts(); renderVesselList(); renderDetail(); }
}

function renderMap() {
  const vs = [], ts = [];
  for (const v of S.vessels.values()) {
    if (v.lat == null) continue;
    const color = SHIP_CATS[catOf(v)].color;
    const moving = v.sog != null && v.sog >= 0.5 && v.cog != null;
    vs.push({ type: "Feature", geometry: { type: "Point", coordinates: [v.lon, v.lat] },
      properties: { mmsi: v.mmsi, color, moving, cog: v.cog ?? 0, stale: isStale(v) } });
    if (v.track.length > 1) ts.push({ type: "Feature", geometry: { type: "LineString", coordinates: v.track }, properties: { color } });
  }
  map.getSource("vessels").setData(fc(vs));
  map.getSource("tracks").setData(fc(ts));
  map.getSource("atons").setData(fc([...S.atons.values()].map((a) => ({
    type: "Feature", geometry: { type: "Point", coordinates: [a.lon, a.lat] }, properties: { mmsi: a.mmsi, name: a.name, source: a.source } }))));
  map.setFilter("vessel-selected", ["==", ["get", "mmsi"], S.selected ?? -1]);
}

function renderCounts() {
  let inside = 0, all = 0;
  for (const v of S.vessels.values()) if (v.lat != null) { all++; if (inAoi(v)) inside++; }
  $("#count").textContent = `${inside} / ${all}`;
  $("#ais-attrib").innerHTML = S.attributions.size ? `<h3>AIS 各來源聲明（照原樣顯示）</h3><p>${[...S.attributions].map(esc).join("<br>")}</p>` : "";
}

function renderUpstream() {
  const el = $("#upstream");
  const now = Date.now();
  let state = "critical", text = "未連線";
  if (S.upstream === "connecting") { state = "warning"; text = "連線中…"; }
  if (S.upstream !== "open" && S.downSince) {
    if (S.downLogged) text = "中斷，重連中";
    else { state = "warning"; text = "重新連線中…"; }
  }
  if (S.upstream === "open") {
    const quiet = now - Math.max(S.lastDataAt, S.subscribedAt) > S.cfg.events.upstream_stale_minutes * 60000;
    state = quiet ? "warning" : "good";
    text = quiet ? "已連線，無資料" : "正常";
  }
  el.dataset.state = state;
  $("#upstream-text").textContent = text;
}

function renderLimits() {
  const l = S.limits;
  if (!l) return;
  $("#limits").innerHTML = `匿名限制：連線 ${l.conns}・${l.rate} 則/秒<br>面積 ${l.area} 平方度・${l.connects_per_min} 次連線/分`;
}

// ------------------------------------------------------------------ 時鐘
function tickClock() {
  const d = new Date();
  $("#clock-utc").textContent = d.toISOString().slice(11, 19);
  $("#clock-tpe").textContent = d.toLocaleTimeString("zh-TW", { hour12: false, timeZone: "Asia/Taipei" });
}
const fmtTime = (ms) => new Date(ms).toLocaleTimeString("zh-TW", { hour12: false, timeZone: "Asia/Taipei" });
function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.round(s / 60)} 分前`;
  return `${(s / 3600).toFixed(1)} 小時前`;
}
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ------------------------------------------------------------------ 訂閱範圍切換
function buildAreaSwitch() {
  const box = $("#area-switch");
  for (const [key, a] of Object.entries(S.cfg.ais.areas)) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = a.label;
    b.dataset.area = key;
    b.setAttribute("aria-pressed", key === S.area);
    b.addEventListener("click", () => setArea(key));
    box.append(b);
  }
}
// fit＝地圖移到新範圍（從 3D 檢視切換時不移，回到 2D 還在原來的風場）
function setArea(key, fit = true) {
  if (key === S.area) return;
  S.area = key;
  $("#area-switch").querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", x.dataset.area === key));
  S.vessels.clear(); S.atons.clear(); S.selected = null;
  const [s, w, n, e] = S.cfg.ais.areas[key].bbox;
  if (fit) map.fitBounds([[w, s], [e, n]], { padding: 30 });
  Ais.subscribe(); // 再送一次 subscribe 會取代前一個訂閱
  Flow.areaChanged();
  Cur.areaChanged();
  S.dirtyMap = S.dirtyLists = true;
}

// ------------------------------------------------------------------ 風場清單
function buildFarmList() {
  const order = { 運轉中: 0, 施工中: 1, 開發中: 2, 規劃中: 3, 暫停開發: 4 };
  const feats = [...S.farms.features].sort((a, b) => order[a.properties.status] - order[b.properties.status] || b.geometry.coordinates[0][0][1] - a.geometry.coordinates[0][0][1]);
  $("#farm-count").textContent = `${feats.length} 座・含 ${S.cfg.events.farm_buffer_m} m 緩衝`;
  const ul = $("#farm-list");
  for (const f of feats) {
    const p = f.properties;
    const li = document.createElement("li");
    li.dataset.id = p.id;
    const cls = { 運轉中: "op", 施工中: "uc", 開發中: "dv", 規劃中: "pl", 暫停開發: "ps" }[p.status];
    li.innerHTML = `<div class="farm-row">
      <span class="name">${esc(p.name)}<span class="badge ${cls}">${p.status}</span></span>
      <span class="ships"><b data-n>0</b><small>艘</small></span>
      <span class="meta">${capText(p)}・${esc(p.name_en)}</span></div>`;
    li.addEventListener("click", () => selectFarm(p.id, true));
    if (Farm3D.has(p.id)) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "v3-mini"; b.textContent = "3D"; b.title = "3D 檢視";
      b.setAttribute("aria-label", `${p.name} 3D 檢視`);
      b.addEventListener("click", (e) => { e.stopPropagation(); selectFarm(p.id, true); Farm3D.open(p.id); });
      li.querySelector(".name").append(b);
    }
    ul.append(li);
  }
}

function renderFarmCounts() {
  const n = {};
  for (const v of S.vessels.values()) for (const id of v.farms.keys()) n[id] = (n[id] || 0) + 1;
  for (const li of document.querySelectorAll("#farm-list li")) li.querySelector("[data-n]").textContent = n[li.dataset.id] || 0;
}

function selectFarm(id, fly) {
  S.selectedFarm = id;
  Sat.select(id);
  Farm3D.select(id);
  map.setFilter("farms-selected", ["==", ["get", "id"], id]);
  document.querySelectorAll("#farm-list li").forEach((li) => li.classList.toggle("active", li.dataset.id === id));
  const f = S.farms.features.find((x) => x.properties.id === id);
  if (fly && f) map.fitBounds(Geo.bboxOf(f.geometry.coordinates[0]), { padding: sheetPad(MOBILE.matches ? 24 : 60), maxZoom: 12 });
}

const capText = (p) => (p.capacity_mw ? p.capacity_mw + " MW" : p.capacity_text || "容量未公開");
function farmTip(p) {
  return `<b>${esc(p.name)}</b><span>${p.status}・${esc(capText(p))}` + cableLine(p) + Sat.tipHtml(p.id) + `</span>` + Power.farmHtml(p.id) + Met.tipHtml(p.id);
}
// 風場提示框的海纜摘要：沒有陣列海纜的風場說明原因（不是漏畫，是沒有公開座標）
function cableLine(p) {
  if (!["運轉中", "施工中"].includes(p.status)) return "";
  const n = { export: 0, array: 0, area: 0 }, sch = { export: 0, array: 0 };
  for (const f of S.cables.features) {
    const q = f.properties, k = q.kind === "corridor" || q.kind === "cable_area" ? "area" : q.kind;
    if (q.farm_id !== p.id && !(k === "area" && { xidao: "changfang", gc_sw: "gc_se" }[p.id] === q.farm_id)) continue;
    n[k]++;
    if (q.precision === "schematic") sch[k]++;
  }
  const mark = (k) => (!sch[k] ? "" : sch[k] === n[k] ? "（示意線）" : `（其中 ${sch[k]} 段示意線）`);
  const parts = [n.export && `輸出 ${n.export} 條${mark("export")}`, n.area && "公告路廊／範圍", n.array && `陣列 ${n.array} 段${mark("array")}`].filter(Boolean);
  return `<br>海纜：${parts.join("、") || "—"}` + (n.array ? "" : "（陣列海纜沒有公開座標，未畫）");
}
const CABLE_KIND = { export: "輸出海纜", array: "陣列海纜", corridor: "海纜路廊（僅公告範圍）", cable_area: "海纜施工範圍" };
function potentialTip(p) {
  return `<b>${esc(p.name)}</b><span>離岸風電潛力場址・第 ${p.no} 處・${esc(p.city)}` +
    `<br>公告面積 ${p.area_km2} km²` +
    (p.farms ? `<br>重疊的風場：${esc(p.farms)}` : "<br>目前沒有和已知風場重疊") +
    (p.note ? `<br><em>${esc(p.note)}</em>` : "") + `</span>`;
}

function cableTip(p) {
  if (p.precision === "schematic")
    return `<b>${esc(p.name)}</b><span>${CABLE_KIND[p.kind] || p.kind}・${esc(p.farm || "")}<br>⚠ 示意線，非實際線位、不可用於航行或下錨判斷</span>`;
  return `<b>${esc(p.name)}</b><span>${CABLE_KIND[p.kind] || p.kind}・${esc(p.farm || "")}` +
    (p.quality_note ? `<br>⚠ 布告點位有修正（見聲明）` : "") + `</span>`;
}
const TURBINE_PREC = {
  turbines: "官方逐支座標",
  cable_endpoints: "由陣列海纜端點推得（非逐支公告座標）",
  satellite_detected: "⚠ 衛星影像偵測，非官方座標",
};
function turbineTip(p) {
  const sat = p.precision === "satellite_detected";
  return `<b>${esc(p.farm)} ${esc(p.id)}</b><span>${TURBINE_PREC[p.precision] || esc(p.precision)}` +
    (sat ? `<br>${esc(p.detect_hits)} 個日期偵測到，誤差約 10～15 m` : "") + `</span>`;
}
function atonTip(p) {
  return `<b>${esc(p.name || "AIS 航標")}</b><span>MMSI ${p.mmsi}・source：${esc(p.source)}</span>`;
}

// ------------------------------------------------------------------ 船舶清單與詳細資料
function buildVesselTools() {
  $("#vessel-search").addEventListener("input", () => renderVesselList());
  $("#vessel-sort").addEventListener("change", () => renderVesselList());
}

function renderVesselList() {
  const q = $("#vessel-search").value.trim().toLowerCase();
  const sort = $("#vessel-sort").value;
  const c = map ? map.getCenter() : { lng: 0, lat: 0 };
  let list = [...S.vessels.values()].filter((v) => v.lat != null && inAoi(v));
  $("#vessel-count").textContent = `${list.length} 艘`;
  if (q) list = list.filter((v) => String(v.mmsi).includes(q) || v.name.toLowerCase().includes(q) || `${kindLabel(v)} ${Roster.find(v)?.name || ""}`.toLowerCase().includes(q));
  const dist = (v) => Geo.distKm(c.lng, c.lat, v.lon, v.lat);
  const cmp = {
    recent: (a, b) => b.time - a.time,
    distance: (a, b) => dist(a) - dist(b),
    type: (a, b) => catOf(a).localeCompare(catOf(b)) || (shipKind(a)?.kind || "~").localeCompare(shipKind(b)?.kind || "~") || (a.type ?? 999) - (b.type ?? 999) || b.time - a.time,
    name: (a, b) => (a.name || "~").localeCompare(b.name || "~"),
  }[sort];
  list.sort(cmp);
  const shown = list.slice(0, 300);
  $("#vessel-list").innerHTML = shown.map((v) => {
    const cat = SHIP_CATS[catOf(v)], kind = kindLabel(v);
    const extra = sort === "distance" ? `${dist(v).toFixed(1)} km` : ago(v.time);
    return `<li data-mmsi="${v.mmsi}" class="${v.mmsi === S.selected ? "active" : ""} ${isStale(v) ? "stale" : ""}">
      <i class="sw" style="background:${cat.color}" title="${kind}"></i>
      <span class="nm">${esc(v.name || "（未知船名）")}<small>${v.mmsi}</small></span>
      <span class="sp">${v.sog != null ? v.sog.toFixed(1) + " kn" : "—"}</span>
      <span class="sub"><span>${kind}・source：${esc(v.source)}</span><span>${extra}</span></span></li>`;
  }).join("") + (list.length > shown.length ? `<li class="more">…另有 ${list.length - shown.length} 艘，請用搜尋縮小範圍</li>` : "");
}
$("#vessel-list").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-mmsi]");
  if (li) selectVessel(Number(li.dataset.mmsi), true);
});

function selectVessel(mmsi, fly) {
  S.selected = mmsi;
  const v = S.vessels.get(mmsi);
  if (fly && v) map.easeTo({ center: [v.lon, v.lat], zoom: Math.max(map.getZoom(), 11), offset: [sheetPad(0).left / 2, -sheetPad(0).bottom / 2] });
  S.dirtyMap = S.dirtyLists = true;
  flush();
}

function renderDetail() {
  const box = $("#vessel-detail");
  const v = S.selected != null && S.vessels.get(S.selected);
  if (!v) { box.hidden = true; return; }
  box.hidden = false;
  const farms = [...v.farms.entries()].map(([id, h]) => farmName(id) + (h.inside ? "" : `（緩衝 ${Math.round(h.distM)} m）`)).join("、");
  const rows = [
    ["MMSI", v.mmsi], ["船名", v.name || "—"], ["呼號", v.callsign || "—"], ["IMO", v.imo || "—"],
    ["船種", kindLabel(v)], ["AIS 船型", shipTypeName(v.type)], ["航速 SOG", v.sog != null ? `${v.sog.toFixed(1)} 節` : "—"],
    ["航向 COG", v.cog != null ? `${v.cog.toFixed(1)}°` : "—"], ["船艏向", v.hdg != null ? `${v.hdg}°` : "—"],
    ["航行狀態", v.nav != null ? NAV_STATUS[v.nav] || v.nav : "—"], ["目的地", v.dest || "—"],
    ["船長", v.length ? `${v.length} m` : "—"],
    ["位置", `${v.lat.toFixed(5)}, ${v.lon.toFixed(5)}`],
    ["最後更新", `${fmtTime(v.time)}（${ago(v.time)}）`],
    ["所在風場", farms || "—"],
    ["資料來源", [...v.sources].join("、")], ["接收站", v.station || "—"],
  ];
  box.innerHTML = `<h3><span>${esc(v.name || "（未知船名）")}</span><button type="button" id="detail-close">關閉</button></h3>
    <dl>${rows.map(([k, val]) => `<dt>${k}</dt><dd>${esc(val)}</dd>`).join("")}</dl>
    ${kindBasis(v) ? `<div class="attr">${kindBasis(v)}</div>` : ""}
    ${v.attribution ? `<div class="attr">${esc(v.attribution)}</div>` : ""}`;
  $("#detail-close").onclick = () => { S.selected = null; S.dirtyMap = S.dirtyLists = true; };
}

function vesselTip(v) {
  if (!v) return "";
  return `<b>${esc(v.name || "（未知船名）")}</b><span>MMSI ${v.mmsi}・${kindLabel(v)}<br>
    ${v.sog != null ? v.sog.toFixed(1) + " 節" : "—"}・COG ${v.cog != null ? v.cog.toFixed(0) + "°" : "—"}・${ago(v.time)}<br>source：${esc(v.source)}</span>`;
}

// ------------------------------------------------------------------ 事件記錄
function buildEventFilters() {
  const box = $("#event-filters");
  for (const [g, name] of Object.entries(EVENT_GROUPS)) {
    const l = document.createElement("label");
    l.innerHTML = `<input type="checkbox" checked> ${name}`;
    l.querySelector("input").addEventListener("change", (e) => { S.eventFilter[g] = e.target.checked; renderEvents(); });
    box.append(l);
  }
  $("#event-clear").addEventListener("click", () => { S.events = []; renderEvents(); });
  $("#event-list").addEventListener("click", (e) => {
    const li = e.target.closest("li[data-i]");
    if (!li) return;
    const ev = S.events[Number(li.dataset.i)];
    if (ev.mmsi != null && S.vessels.has(ev.mmsi)) selectVessel(ev.mmsi, true);
    else if (ev.farm) selectFarm(ev.farm, true);
  });
  renderEvents();
}

function addEvent(kind, { vessel, farm, text }) {
  S.events.push({ kind, at: Date.now(), mmsi: vessel?.mmsi, farm, text });
  if (S.events.length > 1000) S.events.shift();
  if (MOBILE.matches && document.body.dataset.tab !== "events" && S.eventFilter[EVENT_KINDS[kind].group]) {
    S.unseenEvents = (S.unseenEvents || 0) + 1;
    renderTabBadge();
  }
  renderEvents();
}

function renderEvents() {
  const items = [];
  for (let i = S.events.length - 1; i >= 0 && items.length < 300; i--) {
    const e = S.events[i], k = EVENT_KINDS[e.kind];
    if (!S.eventFilter[k.group]) continue;
    items.push(`<li data-i="${i}" data-sev="${k.sev}"><time>${fmtTime(e.at)}</time><span class="kind"><i></i>${k.label}</span><span>${esc(e.text)}</span></li>`);
  }
  $("#event-list").innerHTML = items.join("") || `<li class="empty">尚無事件。進出風場、風場內低速停留、訊號中斷與上游狀態會記在這裡（只計連線後的即時資料）。</li>`;
}
