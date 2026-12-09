// 桌機版：拖拉地圖邊緣調整左欄、右欄寬度與下方事件欄高度；拖到很窄會收合，雙擊拉把恢復預設。
// 大小存在 localStorage，下次打開沿用。手機版不使用。
const Layout = (() => {
  const KEY = "mcc-layout";
  const DEF = { left: 270, right: 330, events: 190 };
  const MIN = { left: 180, right: 220, events: 70 };
  const COLLAPSE = 80; // 拖到比這個小就收合成 0
  let size = { ...DEF };
  try { Object.assign(size, JSON.parse(localStorage.getItem(KEY) || "{}")); } catch { /* 忽略壞掉的設定 */ }
  const handles = {};

  function apply() {
    const b = document.body.style;
    b.setProperty("--left-w", size.left + "px");
    b.setProperty("--right-w", size.right + "px");
    b.setProperty("--events-h", size.events + "px");
    requestAnimationFrame(() => { place(); if (typeof map !== "undefined" && map) map.resize(); });
  }
  // 拉把放在地圖的左、右、下邊緣（欄位收合成 0 時也抓得到）
  function place() {
    const r = document.querySelector("#map").getBoundingClientRect();
    Object.assign(handles.left.style, { left: r.left - 4 + "px", top: r.top + "px", height: r.height + "px" });
    Object.assign(handles.right.style, { left: r.right - 3 + "px", top: r.top + "px", height: r.height + "px" });
    Object.assign(handles.events.style, { left: r.left + "px", top: r.bottom - 3 + "px", width: r.width + "px" });
  }
  function drag(which, e) {
    e.preventDefault();
    const h = handles[which];
    h.setPointerCapture(e.pointerId);
    h.classList.add("active");
    const move = (ev) => {
      let v;
      if (which === "left") v = ev.clientX;
      else if (which === "right") v = window.innerWidth - ev.clientX;
      else v = window.innerHeight - ev.clientY;
      const max = which === "events" ? window.innerHeight * 0.6 : window.innerWidth * 0.45;
      size[which] = v < COLLAPSE ? 0 : Math.round(Math.min(max, Math.max(MIN[which], v)));
      apply();
    };
    const up = () => {
      h.classList.remove("active");
      h.removeEventListener("pointermove", move);
      localStorage.setItem(KEY, JSON.stringify(size));
    };
    h.addEventListener("pointermove", move);
    h.addEventListener("pointerup", up, { once: true });
    h.addEventListener("pointercancel", up, { once: true });
  }
  function init() {
    for (const [k, cls] of [["left", "v"], ["right", "v"], ["events", "h"]]) {
      const el = document.createElement("div");
      el.className = `resizer ${cls}`;
      el.title = "拖拉調整大小，拉到底收合；雙擊恢復預設";
      el.setAttribute("role", "separator");
      el.addEventListener("pointerdown", (e) => drag(k, e));
      el.addEventListener("dblclick", () => { size[k] = DEF[k]; apply(); localStorage.setItem(KEY, JSON.stringify(size)); });
      document.body.append(el);
      handles[k] = el;
    }
    window.addEventListener("resize", () => requestAnimationFrame(place));
    apply();
  }
  return { init };
})();
