// 3D 檢視的場景（Three.js）：海面、天空、風機、海上變電站、AIS 船舶、水下示意。
// 只管畫面；資料與面板在 farm3d.js，使用者按下「3D 檢視」才載入這個檔案和 Three.js。
// 座標：1 單位＝1 公尺，原點在海上變電站（沒有變電站的風場取最靠中央的風機），x 往東、z 往南、y 往上。
// 風機的位置、轉子直徑、基礎型式依資料；變電站外型、基礎細部、水深都是示意。
import * as T from "three";
import { Water } from "three/addons/objects/Water.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const BIG = 2.5;      // 全場、水下透視時設備放大倍率（照實際比例在幾公里外看不到）
const DARK = "#0d141b";
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)");
export const BIG_SCALE = BIG;

// 畫質等級：0 高、1 中、2 低（海面只倒映天空）。跑不順會自動往下降，不會自動升回
const LEVELS = [
  { ratio: 2, objects: true },
  { ratio: 1.25, objects: true },
  { ratio: 1, objects: false },
];

// ---------------------------------------------------------------- 幾何：把很多小零件併成一個（帶頂點顏色），減少繪製次數
class Parts {
  constructor() { this.pos = []; this.nor = []; this.col = []; this.idx = []; }
  add(geo, color, m = new T.Matrix4()) {
    const base = this.pos.length / 3, p = geo.attributes.position, n = geo.attributes.normal;
    const c = new T.Color(color), v = new T.Vector3(), nm = new T.Matrix3().getNormalMatrix(m);
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m); this.pos.push(v.x, v.y, v.z);
      v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize(); this.nor.push(v.x, v.y, v.z);
      this.col.push(c.r, c.g, c.b);
    }
    if (geo.index) for (const i of geo.index.array) this.idx.push(base + i);
    else for (let i = 0; i < p.count; i++) this.idx.push(base + i);
    return this;
  }
  at(geo, color, x, y, z, ry = 0) {
    return this.add(geo, color, new T.Matrix4().makeRotationY(ry).setPosition(x, y, z));
  }
  box(w, h, d, color, x, y, z) { return this.at(new T.BoxGeometry(w, h, d), color, x, y, z); }
  bar(a, b, r, color, seg = 6) {
    const A = new T.Vector3(...a), B = new T.Vector3(...b), d = B.clone().sub(A), len = d.length();
    const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), d.normalize());
    return this.add(new T.CylinderGeometry(r, r, len, seg, 1, true), color,
      new T.Matrix4().compose(A.add(B).multiplyScalar(0.5), q, new T.Vector3(1, 1, 1)));
  }
  rail(hx, hz, y, n = 6) {
    for (const k of [0.6, 1.2]) for (const s of [-1, 1]) {
      this.bar([-hx, y + k, s * hz], [hx, y + k, s * hz], 0.07, YEL, 4);
      this.bar([s * hx, y + k, -hz], [s * hx, y + k, hz], 0.07, YEL, 4);
    }
    for (let i = 0; i <= n; i++) for (const s of [-1, 1]) {
      const x = -hx + (2 * hx * i) / n;
      this.bar([x, y, s * hz], [x, y + 1.2, s * hz], 0.07, YEL, 4);
    }
    return this;
  }
  // 管架式基礎：n 支腳往下張開，整段都有交叉斜撐，從海床一路到水面上。rb、rt＝底部與頂部的半徑，y0＝海床
  jacket(n, rb, rt, y0, top, r, bays) {
    const at = (k, y) => {
      const q = rb + ((rt - rb) * (y - y0)) / (top - y0), a = ((k + 0.5) * 2 * Math.PI) / n;
      return [Math.sin(a) * q, y, Math.cos(a) * q];
    };
    // 每層高度往上遞減，斜撐角度才會接近
    const lv = [y0 + 2], h = top - 0.5 - lv[0], w = Array.from({ length: bays }, (_, i) => 1.35 - (0.7 * i) / Math.max(1, bays - 1));
    const sum = w.reduce((p, c) => p + c, 0);
    for (const x of w) lv.push(lv[lv.length - 1] + (h * x) / sum);
    for (let k = 0; k < n; k++) {
      this.bar(at(k, y0), at(k, top), r, YEL, 8);
      for (let i = 0; i < bays; i++) {
        this.bar(at(k, lv[i]), at(k + 1, lv[i + 1]), r * 0.5, YEL, 5);
        this.bar(at(k + 1, lv[i]), at(k, lv[i + 1]), r * 0.5, YEL, 5);
      }
      this.bar(at(k, lv[0]), at(k + 1, lv[0]), r * 0.5, YEL, 5);
      const [x, , z] = at(k, y0); // 腳底套在基樁上的套管
      this.at(new T.CylinderGeometry(r * 1.9, r * 1.9, 5, 10), YEL, x, y0 + 2, z);
    }
    return this;
  }
  build() {
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new T.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("color", new T.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    return g;
  }
}
const WHITE = "#eef1f3", YEL = "#e8ad12", GREY = "#aeb7be", DARKGREY = "#4d5860", LIGHT = "#d9dee2", RED = "#c43a22", GREEN = "#3e6654";

// 葉片：沿展長放樣（弦長、厚度、扭角漸變）
function bladeGeometry(len) {
  const n = 16, m = 10, k = len / 81, pos = [], idx = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, c = (t < 0.2 ? 3.6 + 1.6 * Math.sin((t / 0.2) * 1.571) : 5.2 * Math.pow(1 - (t - 0.2) / 0.8, 0.85) + 0.5) * k;
    const th = (t < 0.12 ? 3.4 * (1 - t * 3) : 0) * k || c * 0.17 + 0.1, tw = 0.28 * (1 - t);
    for (let j = 0; j < m; j++) {
      const a = (j / m) * Math.PI * 2, x = (Math.cos(a) * c) / 2 - (t > 0.1 ? c * 0.12 : 0), z = (Math.sin(a) * th) / 2;
      pos.push(x * Math.cos(tw) - z * Math.sin(tw), 1.5 + t * (len - 1.5), x * Math.sin(tw) + z * Math.cos(tw) + t * t * 3 * k);
    }
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    const a = i * m + j, b = i * m + ((j + 1) % m);
    idx.push(a, a + m, b, b, a + m, b + m);
  }
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

// fnd：{ type: "jacket"|"mono", legs, foot: "pile"|"bucket", dia, pile（入土深度）}；depth＝水深
function turbineGeometries(model, fnd, depth) {
  const hub = model.hub_m, s = Math.sqrt(model.rotor_m / 167), H = depth + 17; // 大機型的塔與機艙等比加粗
  const base = new Parts(), feet = new Parts();
  if (fnd.type === "mono") { // 單樁：一根大管子插進海床，水面附近換成黃色的轉接段
    const R = fnd.dia / 2, top = 3.6 * s;
    base.at(new T.CylinderGeometry(R, R, Math.max(1, depth - 8), 24, 1, true), GREY, 0, -8 - (depth - 8) / 2, 0)
      .at(new T.CylinderGeometry(top, R + 0.15, 25, 24, 1, true), YEL, 0, 4.5, 0)
      .at(new T.CylinderGeometry(7 * s, 7 * s, 1.2, 24), YEL, 0, 17.6, 0);
    feet.at(new T.CylinderGeometry(R, R, fnd.pile, 24, 1, true), GREY, 0, -depth - fnd.pile / 2, 0);
  } else {
    const rt = 8 * s, rb = rt + 0.158 * H;
    base.jacket(fnd.legs, rb, rt, -depth, 17, 0.8 * s, Math.max(3, Math.round(H / 14)))
      .box(17 * s, 1.4, 17 * s, YEL, 0, 17.6, 0).rail(8.5 * s, 8.5 * s, 18.3);
    for (let k = 0; k < fnd.legs; k++) { // 海床以下：打進去的基樁，或吸力沉箱（只在水下透視顯示）
      const a = ((k + 0.5) * 2 * Math.PI) / fnd.legs, x = Math.sin(a) * rb, z = Math.cos(a) * rb;
      if (fnd.foot === "bucket") {
        base.at(new T.CylinderGeometry(5, 5, 1.6, 20), YEL, x, -depth + 0.8, z);
        feet.at(new T.CylinderGeometry(5, 5, fnd.pile, 20, 1, true), YEL, x, -depth - fnd.pile / 2, z);
      } else feet.bar([x, -depth + 1, z], [x, -depth - fnd.pile, z], 1.3, GREY, 8);
    }
  }
  base.at(new T.CylinderGeometry(3.3 * s, 3.6 * s, 6, 20), YEL, 0, 21, 0)
    .at(new T.CylinderGeometry(2.1 * s, 3.2 * s, hub - 26, 24), WHITE, 0, 24 + (hub - 26) / 2, 0);
  // 機艙：原點在塔頂，+z 朝轉子那一側
  const rx = new T.Matrix4().makeRotationX(Math.PI / 2).setPosition(0, 0, 3.6);
  const nacelle = new Parts().box(6, 6, 11, WHITE, 0, 0.6, -3.5).box(4, 1.2, 5, LIGHT, 0, 4.1, -5)
    .add(new T.CylinderGeometry(3.7, 3.7, 3.4, 28), WHITE, rx).build().scale(s, s, s);
  const blade = bladeGeometry(model.rotor_m / 2), rotor = new Parts();
  rotor.add(new T.SphereGeometry(2.6 * s, 16, 12), WHITE, new T.Matrix4().makeScale(1, 1, 1.25));
  for (let k = 0; k < 3; k++) rotor.add(blade, WHITE, new T.Matrix4().makeRotationZ((k * 2 * Math.PI) / 3));
  return { base: base.build(), nacelle, rotor: rotor.build(), feet: feet.build(), front: 7 * s };
}

// 海上變電站（通用外型，不是實際樣貌）
function substationGeometry(depth) {
  const o = new Parts().jacket(4, 21 + 0.217 * (depth + 20), 21, -depth, 20, 1.3, Math.max(2, Math.round((depth + 20) / 20)));
  const decks = [[20, 46, 34], [27, 46, 34], [34, 44, 32], [41, 40, 28]];
  for (const [y, a, b] of decks) o.box(a, 1, b, LIGHT, 0, y + 0.5, 0).rail(a / 2 - 0.3, b / 2 - 0.3, y + 1, 12);
  for (const [y, a, b] of decks.slice(0, 3)) {
    o.box(a - 9, 5.6, b - 8, y === 27 ? GREY : WHITE, 0, y + 3.8, 0);
    for (const s of [-1, 1]) {
      for (let i = 0; i < 9; i++) o.box(2.4, 2.6, 0.25, i % 3 === 1 ? DARKGREY : LIGHT, -14 + i * 3.5, y + 3.6, s * (b / 2 - 3.95));
      for (let i = 0; i < 6; i++) o.box(0.25, 2.6, 2.6, i % 2 ? DARKGREY : LIGHT, s * (a / 2 - 4.45), y + 3.6, -9 + i * 3.6);
      for (const x of [-1, -0.33, 0.33, 1]) o.bar([x * (a / 2 - 1), y + 1, s * (b / 2 - 1)], [x * (a / 2 - 1), y + 7, s * (b / 2 - 1)], 0.4, YEL);
    }
  }
  for (const x of [-9, 3]) {
    o.box(8, 5, 10, GREY, x, 44.5, 3);
    for (let i = 0; i < 6; i++) o.box(0.35, 4.2, 9, DARKGREY, x - 3 + i * 1.2, 44.4, -0.5);
    for (let i = 0; i < 3; i++) o.at(new T.CylinderGeometry(0.35, 0.6, 3, 8), RED, x - 2.5 + i * 2.5, 48.4, 5);
  }
  o.box(9, 4.5, 8, WHITE, 13, 44.2, -6).bar([17, 41, 10], [17, 66, 10], 0.35, LIGHT);
  o.bar([-17, 42, 10], [-17, 54, 10], 1, YEL).bar([-17, 54, 10], [-34, 61, 20], 0.6, YEL).bar([-17, 57, 10], [-34, 61, 20], 0.15, DARKGREY);
  // 直升機坪
  const hx = -29, hy = 45, hz = -11;
  o.at(new T.CylinderGeometry(12.5, 12.5, 0.9, 8), GREEN, hx, hy, hz, Math.PI / 8);
  o.at(new T.RingGeometry(6.4, 7.4, 40).rotateX(-Math.PI / 2), YEL, hx, hy + 0.6, hz);
  for (const x of [-1.9, 1.9]) o.box(0.9, 0.15, 6, WHITE, hx + x, hy + 0.58, hz);
  o.box(3, 0.15, 0.9, WHITE, hx, hy + 0.58, hz);
  for (const s of [-1, 1]) for (const x of [-7, 4]) o.bar([hx + x, hy - 0.4, hz + s * 6], [hx + 11, hy - 10, hz + s * 5], 0.4, YEL);
  return o.build();
}

// 船：每種船先照典型尺寸（公尺）建好，畫的時候再依船長、船寬縮放。船頭朝 +z，y＝0 是水面
// 船身用船型分類的顏色，船上設備用固定顏色；外型是船種示意，不是各船實際樣貌
function shipShapes() {
  const OUT = [[-0.42, -0.5], [0.42, -0.5], [0.5, -0.38], [0.5, 0.24], [0.3, 0.4], [0, 0.5], [-0.3, 0.4], [-0.5, 0.24], [-0.5, -0.38]];
  const BARGE = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.36], [0.28, 0.5], [-0.28, 0.5], [-0.5, 0.36]];
  // 把平面輪廓拉高成船身，y0～y1 是高度
  const slab = (pts, w, l, y0, y1, x = 0, z = 0) => new T.ExtrudeGeometry(new T.Shape(pts.map(([a, b]) => new T.Vector2(a * w, -b * l))), { depth: y1 - y0, bevelEnabled: false })
    .rotateX(-Math.PI / 2).translate(x, y0, z);
  const BOW = [[-0.5, -0.5], [0.5, -0.5], [0.5, -0.05], [0.3, 0.27], [0, 0.5], [-0.3, 0.27], [-0.5, -0.05]]; // 加高的船艏段
  const hull = (...g) => { const o = new Parts(); for (const x of g) o.add(x, WHITE); return o.build(); };
  const cyl = (r, h, n = 20, r2 = r) => new T.CylinderGeometry(r2, r, h, n);
  const helideck = (o, r, y, z) => o.at(cyl(r, 0.8, 8), GREEN, 0, y, z, Math.PI / 8)
    .at(new T.RingGeometry(r * 0.5, r * 0.6, 32).rotateX(-Math.PI / 2), YEL, 0, y + 0.5, z)
    .box(r * 0.09, 0.1, r * 0.5, WHITE, -r * 0.16, y + 0.5, z).box(r * 0.09, 0.1, r * 0.5, WHITE, r * 0.16, y + 0.5, z).box(r * 0.3, 0.1, r * 0.09, WHITE, 0, y + 0.5, z);
  // 一層船艙加一圈窗
  const deck = (o, w, h, l, y, z, win = true) => { o.box(w, h, l, WHITE, 0, y + h / 2, z); if (win) o.box(w + 0.15, h * 0.32, l + 0.15, DARKGREY, 0, y + h * 0.6, z); return o; };
  // 吊臂：底座、桁架式吊臂（兩根加斜撐）和鋼索
  const crane = (o, a, b, r, w) => {
    o.at(cyl(w * 1.1, a[1] - r, 16), YEL, a[0], (a[1] + r) / 2, a[2]).box(w * 2.6, w * 1.6, w * 2.6, YEL, a[0], a[1] + w * 0.6, a[2]);
    const p = (t, s) => [a[0] + (b[0] - a[0]) * t + s * w * 0.9 * (1 - t * 0.7), a[1] + (b[1] - a[1]) * t + w * 0.6, a[2] + (b[2] - a[2]) * t];
    for (const s of [-1, 1]) o.bar(p(0, s), p(1, s), w * 0.16, YEL);
    for (let i = 0; i < 9; i++) o.bar(p(i / 9, i % 2 ? 1 : -1), p((i + 1) / 9, i % 2 ? -1 : 1), w * 0.09, YEL, 4);
    const m = [a[0], a[1] + w * 5, a[2]];
    return o.bar([a[0], a[1], a[2]], m, w * 0.2, YEL).bar(m, p(1, 0), w * 0.06, DARKGREY, 4).bar(p(1, 0), [b[0], b[1] - w * 4, b[2]], w * 0.06, DARKGREY, 4);
  };
  const mast = (o, y, h, z) => o.bar([0, y, z], [0, y + h, z], 0.25, LIGHT).bar([-1.6, y + h * 0.7, z], [1.6, y + h * 0.7, z], 0.15, LIGHT);
  const S = {};

  // 通用外型：商船駕駛台在船尾，其他偏船頭
  for (const [k, z] of [["aft", -36], ["fore", 16]]) S[k] = { len: 100, beam: 15.4, top: 15.8, hull: hull(slab(OUT, 15.4, 100, -2.1, 3.5)),
    kit: new Parts().box(12.3, 5.6, 13, WHITE, 0, 6.3, z).box(14.2, 1.75, 9, DARKGREY, 0, 9.4, z + 1).box(14.8, 0.9, 12, WHITE, 0, 10.7, z).box(1.8, 4.9, 2, LIGHT, 0, 13.3, z).build() };

  // 人員運輸船：小型雙體船，船艏有頂靠風機的橡膠墊
  const side = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.2], [0.12, 0.5], [-0.12, 0.5], [-0.5, 0.2]];
  S.ctv = { len: 27, beam: 9, top: 10, hull: hull(slab(side, 2.5, 27, -1, 2.3, -3.2), slab(side, 2.5, 27, -1, 2.3, 3.2), slab([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]], 8.4, 23.5, 1.3, 2.5, 0, -0.9)),
    kit: mast(new Parts().box(7, 0.9, 1, "#22282c", 0, 2.1, 11.3).box(6.6, 2.4, 10, WHITE, 0, 3.7, -1.5).box(6.75, 0.8, 9, DARKGREY, 0, 4.1, -1.3)
      .box(4.8, 2.1, 4.6, WHITE, 0, 5.9, 0).box(4.95, 0.9, 4.75, DARKGREY, 0, 6.2, 0).box(1.4, 1.5, 1.4, YEL, -2.4, 3.2, 8).bar([-2.4, 3.9, 8], [0.4, 5.2, 7], 0.16, YEL)
      .bar([-4, 2.5, 10.5], [-4, 3.6, 10.5], 0.08, YEL).bar([4, 2.5, 10.5], [4, 3.6, 10.5], 0.08, YEL).bar([-4, 3.6, 10.5], [-4, 3.6, 4], 0.08, YEL).bar([4, 3.6, 10.5], [4, 3.6, 4], 0.08, YEL), 7, 2.6, -1).build() };

  // 運維母船：高船樓、直升機坪、船舯一座登塔舷梯
  {
    const o = new Parts();
    for (let i = 0; i < 4; i++) deck(o, 17.5 - i * 0.7, 3, 30 - i * 3, 6 + i * 3, 21 - i * 0.8);
    deck(o, 18.5, 3.2, 9, 18, 24); mast(o, 21, 9, 20);
    helideck(o, 9.5, 23, 33); for (const s of [-1, 1]) o.bar([s * 6, 13, 30], [s * 6, 22.6, 36], 0.35, LIGHT);
    o.box(5, 13, 5, LIGHT, 0, 12.5, -4).box(6, 1, 6, YEL, 0, 19.4, -4); // 舷梯塔
    for (const s of [-0.8, 0.8]) o.bar([2, 20.5, -4 + s], [25, 23, -9 + s], 0.28, YEL).bar([2, 22, -4 + s], [25, 24, -9 + s], 0.14, YEL);
    crane(o, [-6.5, 11, -14], [-3, 21, -34], 6, 0.9);
    for (const s of [-1, 1]) o.box(2.4, 5, 5, LIGHT, s * 7, 8.5, -8);
    o.box(17, 0.3, 34, "#5d6b64", 0, 4.7, -27);
    S.sov = { len: 88, beam: 19.5, top: 30, hull: hull(slab(OUT, 19.5, 88, -4, 4.6), slab(BOW, 19.3, 38, 4.6, 7.5, 0, 25)), kit: o.build() };
  }
  // 風機安裝船：四支樁腳和大吊車。AIS 不知道有沒有頂升，一律畫航行時樁腳收起來的樣子
  // tube：樁腳是圓管（Sea Challenger），不然是桁架
  const jackup = (tube) => {
    const o = new Parts();
    for (const x of [-17.5, 17.5]) for (const z of [-48, 34]) {
      if (tube) {
        o.at(cyl(2.4, 71, 16), "#5a4038", x, 30.5, z).at(cyl(2.45, 10, 16), LIGHT, x, 71, z);
        for (const y of [68, 72]) o.at(cyl(2.5, 1.6, 16), RED, x, y, z);
      } else {
        for (const [a, b] of [[-2.2, -2.2], [2.2, -2.2], [2.2, 2.2], [-2.2, 2.2]]) o.bar([x + a, -5, z + b], [x + a, 76, z + b], 0.55, GREY);
        for (let y = 9; y < 74; y += 6.5) for (const [a, b, c, d] of [[-2.2, -2.2, 2.2, -2.2], [2.2, 2.2, -2.2, 2.2], [-2.2, 2.2, -2.2, -2.2], [2.2, -2.2, 2.2, 2.2]]) o.bar([x + a, y, z + b], [x + c, y + 6.5, z + d], 0.3, GREY, 4);
      }
      o.box(9, 7, 9, tube ? WHITE : YEL, x, 12, z);
    }
    for (let i = 0; i < 4; i++) deck(o, 27 - i, 3.4, 17 - i, 8.4 + i * 3.4, 51 - i * 0.5);
    helideck(o, 11, 26, 60); for (const s of [-1, 1]) o.bar([s * 7, 16, 57], [s * 7, 25.6, 63], 0.45, LIGHT);
    o.box(41, 0.3, 74, "#5d6b64", 0, 8.5, -8);
    crane(o, [-17.5, 30, tube ? -60 : -48], [6, 84, 26], 8, 4);
    return { len: 140, beam: 44, top: 86, hull: hull(slab(BARGE, 44, 140, -5, 8.4)), kit: o.build() };
  };
  S.install = jackup(false); S.install_tube = jackup(true);
  // 方形斷面的桁架吊臂，每節可以換色
  const truss = (o, a, b, w, n, colors) => {
    const A = new T.Vector3(...a), d = new T.Vector3(...b).sub(A), side = new T.Vector3(d.z, 0, -d.x).normalize(), up = d.clone().cross(side).normalize();
    const p = (t, i, j) => A.clone().addScaledVector(d, t).addScaledVector(side, (i * w) / 2).addScaledVector(up, (j * w) / 2).toArray();
    const C = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let k = 0; k < n; k++) for (let c = 0; c < 4; c++) {
      const e = C[(c + 1) % 4], t = k / n, u = (k + 1) / n, col = colors[k % colors.length];
      o.bar(p(t, ...C[c]), p(u, ...C[c]), w * 0.11, col, 5).bar(p(t, ...C[c]), p(u, ...e), w * 0.05, col, 4);
    }
    return o;
  };
  // 重吊船 Green Jade：右舷一根高桅杆吊車，吊臂往前放倒擱在支架上，船艏加高、居住艙在最前面（照航港局公告附的照片與公開尺寸）
  {
    const o = new Parts(), x = -14, z = -34;
    o.box(44, 0.3, 150, "#5d6b64", 0, 8.4, -27);
    o.at(cyl(8.5, 36, 28, 6.4), WHITE, x, 26.3, z).at(cyl(7.4, 1.6, 28), GREEN, x, 41, z).at(cyl(7.2, 5, 28), LIGHT, x, 47, z);
    o.at(cyl(5.4, 72, 24, 3.2), WHITE, x, 85.5, z).at(cyl(5, 1.6, 24), LIGHT, x, 74, z).at(cyl(4.4, 4, 20), LIGHT, x, 122, z).box(3, 5, 7, WHITE, x, 126, z + 1);
    o.box(11, 7, 9, WHITE, x, 55, z + 6).bar([x, 58, z + 4], [x, 69, z + 13], 1.1, WHITE).bar([x, 58, z + 14], [x, 69, z + 13], 1, WHITE);
    truss(o, [x, 56, z + 10], [-6, 58, 62], 6, 14, [RED, RED, GREY]);
    o.box(9, 7, 8, WHITE, -6, 58, 65).bar([-6, 58, 68], [-6, 50, 76], 1.6, RED);
    for (const s of [-1.6, 1.6]) o.bar([x + s, 122, z + 3], [-6 + s, 61, 60], 0.22, DARKGREY, 4);
    for (const s of [-5, 5]) for (const q of [44, 52]) o.bar([-6 + s, 8.4, q], [-6 + s, 54.5, q], 0.9, WHITE); // 吊臂支架
    for (const y of [22, 38, 54]) o.box(11.5, 1.2, 9.5, WHITE, -6, y, 48);
    o.at(cyl(3, 12, 18), WHITE, -17, 14.4, -56).box(6, 5, 6, LIGHT, -17, 22.5, -56).bar([-17, 25, -56], [-17, 32, -70], 1.2, WHITE).bar([-17, 32, -70], [-17, 26, -88], 0.9, WHITE); // 副吊車
    for (let i = 0; i < 8; i++) deck(o, 40 - i * 1.2, 3.2, 25 - i * 1.4, 18 + i * 3.2, 79 - i * 0.4);
    deck(o, 42, 3.4, 11, 43.6, 80); mast(o, 47, 11, 78);
    for (const s of [-1, 1]) o.box(3, 3, 9, "#d9541e", s * 21, 23, 72);
    S.lift_jade = { len: 216.5, beam: 49, top: 128, hull: hull(slab(OUT, 49, 216.5, -8.5, 8.3), slab(BOW, 48.8, 62, 8.3, 18, 0, 77.2)), kit: o.build() };
  }
  // 重吊船：船尾的旋轉式吊車（人字架加桁架吊臂），居住艙和直升機坪在船艏（照 SFE Hercules 的公告照片）
  {
    const o = new Parts(), z = -70;
    o.box(43, 0.3, 140, "#3f6b58", 0, 7.2, -25);
    o.at(cyl(14, 6, 36), RED, 0, 10, z).at(cyl(15.5, 1.4, 36), DARKGREY, 0, 13.6, z).box(25, 10, 24, RED, 0, 19, z);
    for (const s of [-1, 1]) {
      o.bar([s * 10, 24, z + 10], [s * 5, 62, z + 4], 1.6, RED).bar([s * 10, 24, z - 9], [s * 5, 62, z + 4], 1.3, WHITE).bar([s * 9, 37, z + 8], [s * 9, 37, z - 5], 0.8, RED);
      o.bar([s * 4, 62, z + 4], [s * 3, 112, z - 52], 0.28, DARKGREY, 4);
      truss(o, [s * 8, 19, z - 11], [s * 3, 112, z - 54], 4, 13, [RED]);
    }
    for (let i = 1; i < 6; i++) { const t = i / 6; o.bar([-8 + 5 * t, 19 + 93 * t, z - 11 - 43 * t], [8 - 5 * t, 19 + 93 * t, z - 11 - 43 * t], 0.6, RED); }
    o.box(12, 1.6, 1.6, RED, 0, 62, z + 4).box(9, 3, 4, RED, 0, 112, z - 54).bar([0, 111, z - 55], [0, 52, z - 55], 0.3, DARKGREY, 4).box(3, 5, 3, YEL, 0, 50, z - 55);
    for (const s of [-1, 1]) { o.at(cyl(2, 9, 14), RED, s * 20, 12, 2).bar([s * 20, 17, 2], [s * 20, 17, 52], 1.1, RED).box(2, 8, 2, RED, s * 20, 11, 50); } // 舷側的甲板吊車
    for (let i = 0; i < 7; i++) deck(o, 36 - i * 1.4, 3.1, 24 - i * 1.6, 8 + i * 3.1, 72 + i * 0.3);
    mast(o, 29.7, 11, 70); helideck(o, 12.5, 29, 96);
    for (const s of [-1, 1]) for (const q of [89, 102]) o.bar([s * 8, 28.6, q], [s * 6, 11, 86], 0.45, LIGHT);
    S.lift = { len: 200, beam: 48, top: 114, hull: hull(slab(OUT, 48, 200, -9, 7), slab(BOW, 47.8, 56, 7, 11, 0, 72)), kit: o.build() };
  }
  // 佈纜船：甲板上的大轉盤、船尾的佈纜滑道
  {
    const o = new Parts();
    for (let i = 0; i < 4; i++) deck(o, 24 - i, 3, 24 - i * 2.5, 9 + i * 3, 38 - i * 0.5);
    mast(o, 21, 9, 34); helideck(o, 10, 24, 48); for (const s of [-1, 1]) o.bar([s * 6, 15, 46], [s * 6, 23.6, 51], 0.4, LIGHT);
    o.box(25, 0.3, 80, "#5d6b64", 0, 6.2, -20);
    for (const [y, r] of [[6.9, 11.6], [13.2, 11.6]]) o.at(cyl(r, 0.9, 40), YEL, 0, y, 6);
    o.at(cyl(10, 5.6, 40), "#23282b", 0, 10.1, 6).at(cyl(3, 9, 20), YEL, 0, 11, 6); // 轉盤與盤著的海纜
    for (let i = 0; i < 12; i++) { const a = (i * Math.PI) / 6; o.bar([Math.sin(a) * 11.2, 7, 6 + Math.cos(a) * 11.2], [Math.sin(a) * 11.2, 13, 6 + Math.cos(a) * 11.2], 0.3, YEL); }
    o.bar([0, 14, 6], [0, 19, -10], 0.5, YEL).bar([0, 19, -10], [0, 10, -28], 0.5, YEL).bar([-4, 6, -10], [0, 19, -10], 0.4, YEL).bar([4, 6, -10], [0, 19, -10], 0.4, YEL);
    o.box(5, 4, 12, LIGHT, 0, 8.3, -34).box(4, 1.2, 16, YEL, 0, 7.4, -50).at(new T.CylinderGeometry(4, 4, 4, 24, 1, false, 0, Math.PI).rotateZ(Math.PI / 2), YEL, 0, 5, -59);
    crane(o, [10, 14, -22], [6, 27, -52], 6, 1.2);
    S.cable = { len: 125, beam: 27, top: 31, hull: hull(slab(OUT, 27, 125, -5, 6), slab(BOW, 26.8, 46, 6, 9, 0, 39.5)), kit: o.build() };
  }
  // 拋石船：石料艙、落管塔、吊車
  {
    const o = new Parts();
    for (let i = 0; i < 5; i++) deck(o, 32 - i * 1.5, 3, 20 - i * 2, 10 + i * 3, 52 - i * 0.5);
    mast(o, 25, 9, 50);
    for (const z of [22, -30]) { // 石料艙
      for (const s of [-1, 1]) o.box(1, 5, 32, DARKGREY, s * 12.5, 9.5, z).box(26, 5, 1, DARKGREY, 0, 9.5, z + s * 16);
      o.at(new T.ConeGeometry(12, 8, 9).scale(1, 1, 1.25), "#857b6f", 0, 11, z);
    }
    for (const [a, b] of [[-5, -5], [5, -5], [5, 5], [-5, 5]]) o.bar([a, 7, -4 + b], [a * 0.5, 40, -4 + b * 0.5], 0.7, YEL); // 落管塔
    for (let i = 0; i < 4; i++) { const k = (y) => 5 - (2.5 * (y - 7)) / 33, y = 7 + i * 8.2, q = k(y), r = k(y + 8.2); for (const s of [-1, 1]) o.bar([-q, y, -4 + s * q], [r, y + 8.2, -4 + s * r], 0.4, YEL, 5).bar([s * q, y, -4 - q], [s * r, y + 8.2, -4 + r], 0.4, YEL, 5); }
    o.box(7, 2, 7, YEL, 0, 40.5, -4).at(cyl(1.3, 32, 14), GREY, 0, 23, -4);
    crane(o, [14, 22, -56], [6, 48, -8], 7, 2.2);
    S.heavy = { len: 155, beam: 36, top: 44, hull: hull(slab(OUT, 36, 155, -6, 7), slab(BOW, 35.8, 50, 7, 10, 0, 52.5)), kit: o.build() };
  }
  // 耙吸式挖泥船：船艏的排泥接頭、駕駛台在前、後面整段是泥艙，舷側吊著吸泥管（照 Brabo、Nile River 的公告照片）
  {
    const o = new Parts(), G = "#2c7a4b";
    for (let i = 0; i < 4; i++) deck(o, 23 - i * 0.8, 3, 17 - i * 1.4, 9 + i * 3, 30 + i * 0.6);
    deck(o, 27.5, 3.2, 9, 21, 32); mast(o, 24, 11, 30);
    for (const s of [-1, 1]) o.box(1, 5.5, 66, G, s * 9.5, 6.6, -18);
    for (const q of [15, -51]) o.box(20, 5.5, 1, G, 0, 6.6, q);
    o.box(18, 0.4, 65, "#6d5c47", 0, 6.4, -18); // 泥艙
    for (let i = 0; i < 7; i++) o.box(19, 0.7, 0.9, G, 0, 9.5, 10 - i * 9.5);
    o.bar([0, 11, 20], [0, 11, -50], 1, G, 10).box(3, 0.4, 62, GREY, 3, 9.9, -18);
    for (const q of [-4, -34]) o.at(cyl(1.7, 7, 14), G, -3.5, 9.5, q);
    o.bar([0, 11, 44], [0, 17, 57], 1, G, 10).bar([0, 17, 57], [0, 12, 64], 1, G, 10).at(cyl(2.6, 1, 16), G, 0, 11.5, 64).bar([-4, 9, 52], [0, 17, 57], 0.6, G).bar([4, 9, 52], [0, 17, 57], 0.6, G); // 艏吹接頭
    o.bar([-15.2, 6, 14], [-15.2, 5, -40], 1, DARKGREY, 10).box(4, 1.8, 4, G, -15.2, 4.6, -42);
    for (const q of [10, -14, -38]) o.box(1.2, 7, 2, G, -11.5, 8, q).bar([-11.5, 11.5, q], [-15.4, 12, q], 0.7, G).bar([-15.4, 12, q], [-15.2, 6, q], 0.15, DARKGREY, 4);
    crane(o, [8, 12, 18], [6, 15, -16], 6, 0.9);
    S.dredge = { len: 130, beam: 28, top: 34, hull: hull(slab(OUT, 28, 130, -6, 4), slab(BOW, 27.8, 50, 4, 9, 0, 40)), kit: o.build() };
  }
  // 離岸工程船：駕駛台上方架高的直升機坪、折臂式大吊車、後面開闊的作業甲板（照 Boka Atlantic、Orient Constructor 的公告照片）
  {
    const o = new Parts();
    for (let i = 0; i < 4; i++) deck(o, 20.5 - i * 0.9, 3, 25 - i * 2.6, 10 + i * 3, 27 - i * 0.3);
    deck(o, 22, 3.2, 10, 22, 28); mast(o, 25, 10, 21);
    helideck(o, 11, 29, 42); for (const s of [-1, 1]) for (const q of [37, 47]) o.bar([s * 6, 28.4, q], [s * 5, 11, 40], 0.4, LIGHT);
    for (const s of [-1, 1]) o.box(2.4, 2.4, 7, "#d9541e", s * 10.8, 15, 18);
    o.box(15, 6, 12, LIGHT, -2, 8.2, 6).box(20.5, 0.3, 48, "#7a5f45", 0, 5.2, -27);
    for (const s of [-1, 1]) o.box(0.4, 1.3, 48, DARKGREY, s * 10.6, 5.8, -27);
    o.at(cyl(2.6, 13, 18), YEL, 7.5, 11.5, -10).box(5, 4, 5, YEL, 7.5, 19.5, -10).bar([7.5, 21, -10], [7.5, 39, -20], 1.3, YEL, 8).bar([7.5, 39, -20], [5, 28, -42], 0.9, YEL, 8)
      .bar([7.5, 25, -14], [7.5, 33, -19], 0.6, LIGHT).bar([5, 28, -42], [5, 17, -42], 0.15, DARKGREY, 4).box(1.4, 2, 1.4, YEL, 5, 16, -42); // 折臂吊車
    S.csv = { len: 110, beam: 23, top: 40, hull: hull(slab(OUT, 23, 110, -5, 5), slab(BOW, 22.8, 50, 5, 10, 0, 30)), kit: o.build() };
  }
  // 駁船：沒有駕駛台的平甲板
  {
    const o = new Parts().box(38, 0.3, 126, "#7b4a48", 0, 4.6, 0);
    for (const q of [-61, 61]) for (const s of [-1, 1]) o.box(4, 2.4, 4, LIGHT, s * 15, 5.8, q).at(cyl(0.5, 1.6, 8), DARKGREY, s * 18.5, 5.2, q * 0.8);
    S.barge = { len: 135, beam: 40, top: 8, hull: hull(slab([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]], 40, 135, -4, 4.5)), kit: o.build() };
  }
  // 支援船、拖船：駕駛台偏船頭，後面是空的作業甲板
  {
    const o = new Parts();
    deck(o, 13, 3, 16, 5.6, 14); deck(o, 11.5, 2.8, 12, 8.6, 14.5); deck(o, 10.5, 3, 7.5, 11.4, 15); mast(o, 14.4, 6, 13);
    for (const s of [-1, 1]) o.box(1.8, 5, 2.4, DARKGREY, s * 4.6, 10.5, 5.5).box(0.4, 1.3, 32, DARKGREY, s * 7, 4.1, -13);
    o.box(13.4, 0.3, 32, "#7a5f45", 0, 3.6, -13).at(new T.CylinderGeometry(1.6, 1.6, 5, 16).rotateZ(Math.PI / 2), YEL, 0, 5.2, 2);
    crane(o, [-5.5, 7.5, -4], [-3, 12, -17], 3.5, 0.6);
    S.work = { len: 60, beam: 15.5, top: 21, hull: hull(slab(OUT, 15.5, 60, -3, 3.5), slab(BOW, 15.3, 27, 3.5, 5.7, 0, 16.5)), kit: o.build() };
  }
  return S;
}
function dotTexture() {
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d");
  g.beginPath(); g.arc(32, 32, 24, 0, 7); g.fillStyle = "#fff"; g.fill(); g.lineWidth = 8; g.strokeStyle = "#1b2630"; g.stroke();
  return new T.CanvasTexture(c);
}

// 可無縫拼接的水面法線：多組整數頻率的正弦波相加（不用外部圖檔）
function waterNormals() {
  const N = 256, H = new Float32Array(N * N), waves = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 70; i++) {
    const f = 2 + Math.floor(Math.pow(rnd(), 1.7) * 38), a = 0.7 + (rnd() - 0.5) * 2.4;
    waves.push([Math.round(f * Math.cos(a)), Math.round(f * Math.sin(a)), rnd() * 6.283, 1.2 / Math.pow(f, 1.15)]);
  }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let v = 0;
    for (const [a, b, c, k] of waves) v += k * Math.sin((2 * Math.PI * (a * x + b * y)) / N + c);
    H[y * N + x] = v;
  }
  const px = new Uint8Array(N * N * 4), n = new T.Vector3();
  const h = (x, y) => H[((y + N) % N) * N + ((x + N) % N)];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    n.set((h(x - 1, y) - h(x + 1, y)) * 1.6, (h(x, y - 1) - h(x, y + 1)) * 1.6, 1).normalize();
    px.set([(n.x * 0.5 + 0.5) * 255, (n.y * 0.5 + 0.5) * 255, (n.z * 0.5 + 0.5) * 255, 255], (y * N + x) * 4);
  }
  const t = new T.DataTexture(px, N, N);
  t.wrapS = t.wrapT = T.RepeatWrapping;
  t.magFilter = T.LinearFilter; t.minFilter = T.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------- 天色：太陽位置用時間與經緯度算，天氣用 WMO 代碼
const mix = (a, b, k) => a + (b - a) * k, mix3 = (a, b, k) => a.map((x, i) => mix(x, b[i], k));
const step = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
// 太陽高度角、方位角（度；方位從北順時針），誤差約 0.1 度內；am＝還沒過中天
function sunAt(ms, lon, lat) {
  const D = Math.PI / 180, d = (ms - 946728000000) / 864e5;
  const g = (357.529 + 0.98560028 * d) * D, L = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D, e = 23.439 * D;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
  const H = ((18.697374558 + 24.06570982441908 * d) * 15 + lon) * D - ra, p = lat * D;
  const alt = Math.asin(Math.sin(p) * Math.sin(dec) + Math.cos(p) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(-Math.sin(H), Math.tan(dec) * Math.cos(p) - Math.sin(p) * Math.cos(H));
  return { alt: alt / D, az: ((az / D) + 360) % 360, am: Math.sin(H) < 0 };
}
// cover＝雲量、rain＝雨勢、fog＝霧、thunder＝雷雨；沒有資料時當一般多雲
function skyOf(code) {
  const k = (cover, rain = 0, fog = 0, thunder = false) => ({ cover, rain, fog, thunder });
  if (code == null) return k(0.42);
  if (code <= 3) return k([0.05, 0.25, 0.55, 1][code]);
  if (code === 45 || code === 48) return k(0.9, 0, 1);
  if (code >= 95) return k(1, 0.9, 0, true);
  if (code >= 51 && code <= 57) return k(1, 0.25);
  if ([65, 67, 82, 86].includes(code)) return k(1, 1);
  if ([63, 81].includes(code)) return k(1, 0.7);
  return k(1, 0.45);
}

function skyDome() {
  const v = (x, y, z) => ({ value: new T.Vector3(x, y, z) }), n = (x) => ({ value: x });
  return new T.Mesh(new T.SphereGeometry(90000, 32, 20), new T.ShaderMaterial({
    side: T.BackSide, depthWrite: false, fog: false,
    uniforms: { zen: v(0.2, 0.38, 0.6), hor: v(0.77, 0.82, 0.855), cloud: v(0.72, 0.76, 0.8), sun: v(0, 1, 0), cover: n(0.42), warm: n(0), stars: n(0), disc: n(0), haze: n(0), flash: n(0) },
    vertexShader: "varying vec3 p; void main(){ p = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    fragmentShader: `varying vec3 p; uniform vec3 zen, hor, cloud, sun; uniform float cover, warm, stars, disc, haze, flash;
      float h(vec2 a){ return fract(sin(dot(a, vec2(127.1, 311.7))) * 43758.5); }
      float n(vec2 a){ vec2 i = floor(a), f = fract(a); f = f*f*(3.-2.*f);
        return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
      float fb(vec2 a){ float v = 0., k = .5; for (int i = 0; i < 4; i++) { v += k*n(a); a *= 2.1; k *= .5; } return v; }
      void main(){ vec3 d = normalize(p); float y = max(d.y, 0.);
        vec3 c = mix(hor, zen, smoothstep(0., .3, y));
        // 日出日落：太陽那一側的低空偏橘
        float side = max(dot(normalize(d.xz + 1e-5), normalize(sun.xz + 1e-5)), 0.);
        c = mix(c, vec3(.98, .56, .3), warm * (.15 + .75 * side * side) * (1. - smoothstep(0., .4, y)));
        float s = max(dot(d, sun), 0.);
        c += vec3(1., .86, .66) * disc * (pow(s, 1500.) * 1.5 + pow(s, 40.) * .22);
        vec2 q = d.xz / (y + .35) * 70., id = floor(q);
        c += stars * step(.985, h(id)) * smoothstep(.16, .0, length(fract(q) - .5)) * (.4 + .6 * h(id + 7.)) * smoothstep(.03, .25, y);
        float a = mix(.78, .0, cover), k = smoothstep(a, a + .3, fb(d.xz / (y + .12) * 1.3));
        c = mix(c, cloud * mix(1., .82 + .36 * fb(d.xz / (y + .12) * 2.2), cover), k * mix(.5, .95, cover) * smoothstep(0., .2, y));
        c = mix(c, hor, haze * (1. - .4 * smoothstep(.1, .9, y)));
        gl_FragColor = vec4(c + flash * vec3(.3, .32, .4), 1.); }`,
  }));
}

// 雨絲：跟著鏡頭的一塊範圍，位移全在顯示卡上算
function rainLines(count) {
  const seed = new Float32Array(count * 6), end = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const p = [Math.random() * 120, Math.random() * 90, Math.random() * 120];
    seed.set([...p, ...p], i * 6); end[i * 2 + 1] = 1;
  }
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.BufferAttribute(seed, 3));
  g.setAttribute("tail", new T.BufferAttribute(end, 1));
  const m = new T.LineSegments(g, new T.ShaderMaterial({
    transparent: true, depthWrite: false, fog: false,
    uniforms: { t: { value: 0 }, k: { value: 1 }, slant: { value: new T.Vector2() }, col: { value: new T.Vector4(1, 1, 1, 0.3) } },
    vertexShader: `attribute float tail; uniform float t, k; uniform vec2 slant;
      void main(){ vec3 c = cameraPosition / k, q;
        q.y = mod(position.y - t * 38. - c.y, 90.) - 45.;
        q.xz = mod(position.xz - slant * q.y - c.xz, 120.) - 60.;
        q += tail * vec3(-slant.x, 1., -slant.y) * 2.4;
        gl_Position = projectionMatrix * viewMatrix * vec4((c + q) * k, 1.); }`,
    fragmentShader: "uniform vec4 col; void main(){ gl_FragColor = col; }",
  }));
  m.frustumCulled = false; m.renderOrder = 9; m.visible = false;
  return m;
}
function glowTexture() {
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const x = c.getContext("2d"), g = x.createRadialGradient(32, 32, 2, 32, 32, 32);
  g.addColorStop(0, "#fff"); g.addColorStop(0.25, "rgba(255,255,255,.85)"); g.addColorStop(1, "rgba(255,255,255,0)");
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  return new T.CanvasTexture(c);
}

// ---------------------------------------------------------------- 場景
export function createScene(root, data, { quality = "auto", mobile = false, onSelect = () => {}, onFly = () => {} } = {}) {
  const lat0 = data.origin[1], kx = 111320 * Math.cos((lat0 * Math.PI) / 180), kz = 110800;
  const xz = ([lon, lat]) => [(lon - data.origin[0]) * kx, -(lat - data.origin[1]) * kz];

  const renderer = new T.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false; // 只有變電站有陰影，位置不動，換倍率時才重算
  renderer.domElement.className = "v3-canvas";
  root.prepend(renderer.domElement);
  const labels = document.createElement("div");
  labels.className = "v3-labels";
  renderer.domElement.after(labels);

  const scene = new T.Scene();
  scene.background = new T.Color(DARK);
  scene.fog = new T.Fog("#c3d0d9", 1500, 9000);
  const cam = new T.PerspectiveCamera(38, 1, 1, 200000);
  const ctl = new OrbitControls(cam, renderer.domElement);
  Object.assign(ctl, { enableDamping: true, dampingFactor: 0.08, screenSpacePanning: false, maxPolarAngle: 1.52, minDistance: 90, maxDistance: 40000, zoomSpeed: 0.8 });

  const hemi = new T.HemisphereLight("#e3efff", "#4c6a86", 2);
  scene.add(hemi);
  const sunDir = new T.Vector3(0.55, 0.75, -0.55).normalize();
  const sun = new T.DirectionalLight("#fff4e2", 3.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  scene.add(sun);

  const sky = skyDome();
  scene.add(sky);
  // 切成小格：整片只用兩個三角形時深度算不準，海面會蓋住甲板低的小船
  const water = new Water(new T.PlaneGeometry(180000, 180000, 60, 60), {
    textureWidth: mobile ? 512 : 1024, textureHeight: mobile ? 512 : 1024, waterNormals: waterNormals(),
    sunDirection: sunDir, sunColor: "#8a8f94", waterColor: "#0b3f66", distortionScale: 2.6, fog: true,
  });
  water.rotation.x = -Math.PI / 2;
  water.material.uniforms.size.value = 1.6;
  scene.add(water);
  const mirror = water.onBeforeRender;
  const things = new T.Group(); // 會被倒映的物件
  scene.add(things);
  const rain = rainLines(mobile ? 500 : 1100);
  scene.add(rain);
  water.onBeforeRender = (...a) => { // 低畫質：倒影只畫天空；雨絲不倒映
    const v = things.visible, w = rain.visible;
    rain.visible = false;
    if (!LEVELS[level].objects) things.visible = false;
    mirror.apply(water, a);
    things.visible = v; rain.visible = w;
  };

  // 風機：同機型、同基礎的一組，共用底座＋塔、機艙、轉子三個零件，用 instancing 一次畫完
  const solid = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, side: T.DoubleSide });
  const inst = (g, n, parent) => { const m = new T.InstancedMesh(g, solid, n); m.frustumCulled = false; parent.add(m); return m; };
  const under = new T.Group(), items = [];
  const groups = data.groups.map((d) => {
    const geo = turbineGeometries(d.model, d.foundation, data.depth), n = d.turbines.length;
    const list = d.turbines.map((t) => {
      const [x, z] = xz(t.coord), it = { id: t.id, kind: "turbine", x, z, top: d.model.hub_m, phase: ((items.length * 137.5) % 120) * (Math.PI / 180) };
      items.push(it);
      return it;
    });
    const feet = inst(geo.feet, n, under);
    list.forEach((t, i) => feet.setMatrixAt(i, new T.Matrix4().makeScale(BIG, BIG, BIG).setPosition(t.x, 0, t.z)));
    // 下風型：轉子在塔的背風側
    return { model: d.model, list, front: geo.front, side: d.model.downwind ? -1 : 1, spin: 0, omega: 0.6,
      base: inst(geo.base, n, things), nac: inst(geo.nacelle, n, things), rot: inst(geo.rotor, n, things) };
  });
  const hubMax = Math.max(...groups.map((g) => g.model.hub_m)), big = Math.max(1, hubMax / 110); // 機型大，鏡頭跟著拉遠
  let oss = null, ossItem = null;
  if (data.hasOss) {
    oss = new T.Mesh(substationGeometry(data.depth), solid);
    oss.rotation.y = -0.35;
    oss.castShadow = oss.receiveShadow = true;
    things.add(oss);
    ossItem = { id: "oss", kind: "oss", x: 0, z: 0, top: 56 };
  }
  const all = ossItem ? [...items, ossItem] : items;

  // 風場邊界（全場、水下透視）與水下示意
  const ring = data.ring.map(xz);
  // 很多段折線併成一個物件
  const lines = (list, y, r, color, parent) => {
    const p = new Parts();
    for (const pts of list) for (let i = 1; i < pts.length; i++) {
      const [ax, az] = pts[i - 1], [bx, bz] = pts[i], L = Math.hypot(bx - ax, bz - az);
      if (L < 1) continue;
      const ex = ((bx - ax) / L) * r * 0.6, ez = ((bz - az) / L) * r * 0.6; // 兩端各多一點，轉角才接得起來
      p.bar([ax - ex, y, az - ez], [bx + ex, y, bz + ez], r, color, 6);
    }
    if (p.idx.length) parent.add(new T.Mesh(p.build(), new T.MeshBasicMaterial({ vertexColors: true })));
  };
  // 水深、入土深度和設備用同一個倍率放大，比例才對
  const SEABED = data.depth * BIG, SOIL = (Math.max(...data.groups.map((g) => g.foundation.pile)) + 8) * BIG;
  const border = new T.Group();
  lines([ring], 6, Math.min(24, Math.max(10, Math.hypot(...[0, 1].map((k) => Math.max(...ring.map((p) => p[k])) - Math.min(...ring.map((p) => p[k])))) / 450)), "#9887ef", border);
  lines([ring], 0, 5, "#9887ef", under); // 水下透視看得近，用細線才不會擋住基礎
  scene.add(border, under);
  const shape = new T.Shape(ring.map(([x, z]) => new T.Vector2(x, -z)));
  const slab = (depth, y, color, opacity, order) => {
    const m = new T.Mesh(new T.ExtrudeGeometry(shape, { depth, bevelEnabled: false }),
      new T.MeshStandardMaterial({ color, transparent: true, opacity, depthWrite: false, side: T.DoubleSide }));
    m.rotation.x = -Math.PI / 2; m.position.y = y; m.renderOrder = order;
    under.add(m);
  };
  // 上下兩塊各留一點空隙，不和海床同一平面（重疊會閃爍、出現色塊）
  slab(SOIL, -SEABED - SOIL - 4, "#5a4a34", 0.3, 1);
  const bed = new T.Mesh(new T.ShapeGeometry(shape),
    new T.MeshStandardMaterial({ color: "#6b5f48", transparent: true, opacity: 0.62, depthWrite: false, side: T.DoubleSide }));
  bed.rotation.x = -Math.PI / 2; bed.position.y = -SEABED; bed.renderOrder = 2;
  under.add(bed);
  slab(SEABED - 6, -SEABED + 6, "#2374a8", 0.22, 3);
  lines(data.cables.map((c) => c.map(xz)), -SEABED + 5, 4, "#e08fd0", under);
  // 風場範圍：看全場、送出海纜裁切、平移限制都用這個框
  const xs = [...ring.map((p) => p[0]), ...items.map((t) => t.x)], zs = [...ring.map((p) => p[1]), ...items.map((t) => t.z)];
  const box = { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
  // 送出海纜：只畫風場裡面和外圍 3 公里（每 150 m 取一點，留下框內的連續段）
  const clip = (pts) => {
    const runs = [];
    let run = null;
    const put = (p) => {
      if (p[0] > box.x0 - 3000 && p[0] < box.x1 + 3000 && p[1] > box.z0 - 3000 && p[1] < box.z1 + 3000) { if (!run) runs.push(run = []); run.push(p); }
      else run = null;
    };
    pts.forEach((p, i) => {
      if (i) {
        const q = pts[i - 1], n = Math.ceil(Math.hypot(p[0] - q[0], p[1] - q[1]) / 150);
        for (let k = 1; k < n; k++) put([q[0] + ((p[0] - q[0]) * k) / n, q[1] + ((p[1] - q[1]) * k) / n]);
      }
      put(p);
    });
    return runs;
  };
  lines(data.exports.flatMap((c) => clip(c.map(xz))), -SEABED + 9, 7, "#ffe08a", under);
  // 送出方向的標籤：放在路線離開畫面範圍的地方，靠太近的合成一個
  const outs = [];
  for (const o of data.routes) {
    const run = clip(o.coords.map(xz))[0], e = run?.[run.length - 1];
    if (!e) continue;
    const near = outs.find((q) => Math.hypot(q.x - e[0], q.z - e[1]) < 2000);
    if (near) near.names.push(o.name); else outs.push({ x: e[0], z: e[1], names: [o.name] });
  }
  const grid = new T.GridHelper(120000, 60, "#1d2c38", "#17232d");
  grid.position.y = -SEABED - SOIL - 20;
  under.add(grid);

  // AIS 船舶：資料由 farm3d.js 每 2 秒交進來，畫在最後回報的位置，不推算移動
  const MAXS = 400, ships = new Map(), shapes = shipShapes();
  const shipMesh = (g, m) => { const k = new T.InstancedMesh(g, m, MAXS); k.frustumCulled = false; k.count = 0; things.add(k); return k; };
  const paint = new T.MeshStandardMaterial({ roughness: 0.6, side: T.DoubleSide });
  for (const k of Object.values(shapes)) Object.assign(k, { mHull: shipMesh(k.hull, paint), mKit: shipMesh(k.kit, solid), n: 0 });
  const dots = new T.Points(new T.BufferGeometry(), new T.PointsMaterial({ size: 11, sizeAttenuation: false, map: dotTexture(), vertexColors: true, transparent: true, alphaTest: 0.3, fog: false, toneMapped: false }));
  dots.geometry.setAttribute("position", new T.BufferAttribute(new Float32Array(MAXS * 3), 3));
  dots.geometry.setAttribute("color", new T.BufferAttribute(new Float32Array(MAXS * 3), 3));
  dots.geometry.setDrawRange(0, 0);
  dots.frustumCulled = false; dots.renderOrder = 5;
  scene.add(dots);

  // 夜間燈光（示意）：風機機艙頂紅燈、平台與變電站的白光
  const lampAt = []; // [x, y, z, 顏色]；y 是還沒放大的高度，x、z 的偏移也要跟著放大
  for (const t of items) lampAt.push([t.x, t.z, 0, t.top + 7, 0, "#ff4a3d"], [t.x, t.z, 0, 20, 0, "#ffd9a0"]);
  if (ossItem) for (const [x, y, z] of [[-20, 36, 17], [20, 36, 17], [-20, 36, -17], [20, 36, -17], [0, 29, 18], [0, 29, -18], [17, 66, 10]]) lampAt.push([0, 0, x, y, z, y > 60 ? "#ff4a3d" : "#ffe2b0"]);
  const lamps = new T.Points(new T.BufferGeometry(), new T.PointsMaterial({ size: 9, sizeAttenuation: false, map: glowTexture(), vertexColors: true, transparent: true, depthWrite: false, toneMapped: false }));
  lamps.geometry.setAttribute("position", new T.BufferAttribute(new Float32Array(lampAt.length * 3), 3));
  lamps.geometry.setAttribute("color", new T.BufferAttribute(new Float32Array(lampAt.flatMap((l) => new T.Color(l[5]).toArray())), 3));
  lamps.frustumCulled = false; lamps.renderOrder = 4; lamps.visible = false;
  scene.add(lamps);

  // ---------------------------------------------------------------- 狀態
  let level = quality === "auto" ? (mobile ? 1 : 0) : Math.min(2, Math.max(0, +quality || 0));
  let scale = 1, yaw = Math.PI * 0.75, clock = 0;
  let running = false, raf = 0, last = 0, tween = null, selected = null, hover = null, W = 1, H = 1;
  const inset = { right: 0, bottom: 0 };
  const dt = { sum: 0, n: 0, skip: 20 };
  const mat = new T.Matrix4(), yawM = new T.Matrix4(), tmp = new T.Matrix4(), v3 = new T.Vector3();

  function placeStatic() {
    const S = new T.Matrix4().makeScale(scale, scale, scale);
    yawM.makeRotationY(yaw);
    for (const g of groups) {
      const face = new T.Matrix4().makeRotationY(yaw + (g.side < 0 ? Math.PI : 0));
      g.list.forEach((t, i) => {
        g.base.setMatrixAt(i, mat.copy(S).setPosition(t.x, 0, t.z));
        g.nac.setMatrixAt(i, mat.multiplyMatrices(face, S).setPosition(t.x, g.model.hub_m * scale, t.z));
      });
      g.base.instanceMatrix.needsUpdate = g.nac.instanceMatrix.needsUpdate = true;
    }
    oss?.scale.setScalar(scale);
    placeShips();
    const lp = lamps.geometry.attributes.position;
    lampAt.forEach(([x, z, dx, y, dz], i) => lp.setXYZ(i, x + dx * scale, y * scale, z + dz * scale));
    lp.needsUpdate = true;
    sun.position.copy(sunDir).multiplyScalar(600 * scale);
    const s = 75 * scale;
    Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 100 * scale, far: 1200 * scale });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.normalBias = 0.15 * scale;
    renderer.shadowMap.needsUpdate = true;
  }
  function placeShips() {
    let i = 0;
    for (const k of Object.values(shapes)) k.n = 0;
    const p = dots.geometry.attributes.position, c = dots.geometry.attributes.color, col = new T.Color();
    for (const t of ships.values()) {
      col.set(t.color); if (t.stale) col.lerp(new T.Color("#5b646b"), 0.7);
      p.setXYZ(i, t.x, (t.top + 5) * scale, t.z); c.setXYZ(i, col.r, col.g, col.b); i++;
      const k = shapes[t.shape], q = t.len / k.len;
      mat.makeRotationY(Math.PI - (t.hdg * Math.PI) / 180).scale(v3.set((t.beam / k.beam) * scale, q * scale, q * scale)).setPosition(t.x, 0, t.z);
      k.mHull.setMatrixAt(k.n, mat); k.mHull.setColorAt(k.n, col); k.mKit.setMatrixAt(k.n++, mat);
    }
    for (const k of Object.values(shapes)) {
      k.mHull.count = k.mKit.count = k.n;
      k.mHull.instanceMatrix.needsUpdate = k.mKit.instanceMatrix.needsUpdate = true;
      if (k.mHull.instanceColor) k.mHull.instanceColor.needsUpdate = true;
    }
    p.needsUpdate = c.needsUpdate = true;
    dots.geometry.setDrawRange(0, i);
  }
  // list：{ id, name, coord, hdg, len, beam, shape, color, stale }；beam 沒資料時照該船種的典型比例
  function setShips(list) {
    const seen = new Set();
    for (const q of list.slice(0, MAXS)) {
      const [x, z] = xz(q.coord), k = shapes[q.shape], beam = q.beam || (q.len / k.len) * k.beam;
      seen.add(q.id);
      if (!ships.has(q.id)) ships.set(q.id, { kind: "ship" });
      Object.assign(ships.get(q.id), q, { x, z, beam, top: (q.len / k.len) * k.top });
    }
    for (const [id, t] of ships) if (!seen.has(id)) {
      ships.delete(id);
      if (hover === t) hover = null;
      if (selected === t) select(null);
    }
    placeShips();
  }
  function placeRotors() {
    for (const g of groups) {
      const d = g.front * g.side * scale, fx = Math.sin(yaw) * d, fz = Math.cos(yaw) * d;
      g.list.forEach((t, i) => {
        // 從上風處看是順時針轉
        mat.copy(yawM).multiply(tmp.makeRotationZ(-(g.spin + t.phase))).scale(v3.set(scale, scale, scale));
        g.rot.setMatrixAt(i, mat.setPosition(t.x + fx, g.model.hub_m * scale, t.z + fz));
      });
      g.rot.instanceMatrix.needsUpdate = true;
    }
  }

  // 標籤：選取的、滑鼠指到的、海上變電站、送出方向
  const pills = {};
  function pill(key, text, x, y, z, on) {
    let el = pills[key];
    if (!on) { if (el) el.hidden = true; return; }
    if (!el) { el = pills[key] = document.createElement("div"); el.className = `v3-pill ${key.replace(/\d+$/, "")}`; el.append(document.createElement("span")); labels.append(el); }
    if (el.textContent !== text) el.firstChild.textContent = text;
    v3.set(x, y, z).project(cam);
    el.hidden = v3.z > 1 || Math.abs(v3.x) > 1.05 || Math.abs(v3.y) > 1.05;
    // 靠右邊時標籤往左放，才不會被切掉
    el.classList.toggle("left", v3.x > 0.55);
    el.style.transform = `translate(${((v3.x + 1) / 2) * W}px, ${((1 - v3.y) / 2) * H}px)`;
  }
  const nameOf = (t) => (t.kind === "ship" ? t.name : t.kind === "oss" ? "海上變電站" : `風機 ${t.id}`);
  function placePills() {
    const p = (key, t, on) => pill(key, t ? nameOf(t) : "", t?.x, ((t?.top || 0) + (t?.kind === "ship" ? 5 : 12)) * scale, t?.z, on && !!t);
    p("oss", ossItem, ossItem && selected !== ossItem);
    p("sel", selected, true);
    p("hov", hover, hover && hover !== selected && hover !== ossItem);
    outs.forEach((o, i) => pill(`out${i}`, `送往${o.names.join("、")} →`, o.x, -SEABED + 40, o.z, under.visible));
  }

  // 找離游標最近的風機／變電站／船（把塔身投影到畫面上，算點到線段的距離）
  function pickAt(cx, cy, r) {
    const b = renderer.domElement.getBoundingClientRect(), px = cx - b.left, py = cy - b.top;
    let best = null, bd = r;
    for (const t of [...all, ...ships.values()]) {
      v3.set(t.x, 0, t.z).project(cam);
      if (v3.z > 1) continue;
      const ax = ((v3.x + 1) / 2) * W, ay = ((1 - v3.y) / 2) * H, depth = v3.z;
      v3.set(t.x, t.top * scale, t.z).project(cam);
      const dx = ((v3.x + 1) / 2) * W - ax, dy = ((1 - v3.y) / 2) * H - ay;
      const u = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
      // 變電站比較寬，近看時放寬到大約半個平台
      const wide = t.kind === "oss" ? Math.hypot(dx, dy) * 0.45 : 0;
      const d = Math.max(0, Math.hypot(px - ax - u * dx, py - ay - u * dy) - wide) + depth * 0.01;
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }
  const el = renderer.domElement;
  let down = null;
  el.addEventListener("pointerdown", (e) => { down = e.isPrimary ? [e.clientX, e.clientY] : null; tween = null; });
  el.addEventListener("wheel", () => { tween = null; }, { passive: true });
  el.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || e.buttons) return;
    hover = pickAt(e.clientX, e.clientY, 16);
    el.style.cursor = hover ? "pointer" : "";
  });
  el.addEventListener("pointerleave", () => { hover = null; });
  let tap = null; // 上一次點到的東西，用來判斷雙擊（手機沒有可靠的 dblclick，自己算）
  el.addEventListener("pointerup", (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) { tap = null; return; }
    const mouse = e.pointerType === "mouse", now = e.timeStamp; // 用事件本身的時間，畫面卡頓時才不會誤判
    if (mouse && e.button !== 0) return;
    // 第一下選取後卡片會換內容、畫面可能微移，所以第二下以第一下點到的為準
    if (tap && now - tap.at < 400 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < (mouse ? 10 : 30) && find(tap.id)) {
      const id = tap.id; tap = null;
      select(find(id)); return onFly();
    }
    const t = pickAt(e.clientX, e.clientY, mouse ? 16 : 28);
    tap = t && { id: t.id, at: now, x: e.clientX, y: e.clientY };
    select(t);
  });
  el.addEventListener("webglcontextlost", (e) => { e.preventDefault(); stop(); api.onLost?.(); });

  const find = (id) => ships.get(id) || all.find((t) => t.id === id) || null;
  function select(t) {
    selected = t; hover = null;
    onSelect(t && { id: t.id, kind: t.kind });
  }

  // ---------------------------------------------------------------- 天色與天氣
  let env = { alt: 45, az: 150, w: skyOf(null) }, envKey = "", flashAt = 0, flash = 0, hemiBase = 2;
  function applyEnv() {
    const wet = under.visible; // 水下透視固定用明亮光線，才看得清楚基礎
    const { alt, az, w } = wet ? { alt: 50, az: 150, w: skyOf(1) } : env;
    const D = step(-9, 9, alt), dusk = Math.exp(-(((alt - 0.5) / 6) ** 2)), over = step(0.5, 1, w.cover), gloom = w.thunder ? 1 : w.rain * 0.6;
    const u = sky.material.uniforms, grey = mix3([0.075, 0.09, 0.125], [0.64, 0.68, 0.72], D).map((x) => x * (1 - 0.4 * gloom));
    let zen = mix3(mix3([0.03, 0.05, 0.105], [0.2, 0.38, 0.6], D), [0.27, 0.29, 0.45], dusk * 0.5);
    let hor = mix3(mix3([0.085, 0.115, 0.18], [0.77, 0.82, 0.855], D), [0.86, 0.62, 0.52], dusk * 0.5);
    zen = mix3(zen, grey.map((x) => x * 0.9), over * 0.9); hor = mix3(hor, grey, over * 0.75);
    u.zen.value.fromArray(zen); u.hor.value.fromArray(hor);
    u.cloud.value.fromArray(mix3(mix3([0.1, 0.12, 0.17], [0.75, 0.79, 0.83], D), [0.8, 0.6, 0.56], dusk * 0.5 * (1 - over)).map((x, i) => mix(x, grey[i], over)));
    u.cover.value = w.cover; u.haze.value = w.fog; u.warm.value = dusk * (1 - 0.75 * over); u.stars.value = (1 - D) * (1 - w.cover); u.disc.value = step(-1.5, 1, alt) * (1 - over);
    const rad = Math.PI / 180, dir = (a, z) => [Math.sin(z * rad) * Math.cos(a * rad), Math.sin(a * rad), -Math.cos(z * rad) * Math.cos(a * rad)];
    u.sun.value.fromArray(dir(alt, az));
    scene.fog.color.setRGB(...(wet ? [0.05, 0.08, 0.106] : hor), T.SRGBColorSpace);
    // 主光源：白天是太陽，太陽下山後換成固定方向的微弱月光（示意）
    const S = 3.2 * step(-2, 12, alt) * (1 - 0.8 * over), day = S > 0.45;
    sunDir.fromArray(day ? dir(Math.max(8, alt), az) : dir(45, 150));
    sun.color.setRGB(...(day ? mix3([1, 0.93, 0.8], [1, 0.62, 0.36], dusk) : [0.62, 0.74, 1]));
    sun.intensity = Math.max(S, 0.55 * (1 - 0.5 * over));
    hemiBase = 2 * mix(0.42, 1, D ** 0.7) * (1 - 0.2 * gloom); hemi.intensity = hemiBase;
    hemi.color.setRGB(...mix3([0.5, 0.62, 0.9], [0.77, 0.87, 1], D));
    const wu = water.material.uniforms;
    wu.waterColor.value.set("#0b3f66").multiplyScalar(mix(0.16, 1, D) * (1 - 0.3 * gloom));
    wu.sunColor.value.set("#8a8f94").multiplyScalar(Math.max(0.1, S / 3.2));
    lamps.visible = !wet && D < 0.6; lamps.material.opacity = step(0.6, 0.25, D);
    rain.visible = !wet && w.rain > 0;
    rain.material.uniforms.col.value.set(...mix3([0.45, 0.5, 0.6], [0.86, 0.9, 0.95], D), 0.16 + 0.3 * w.rain);
    rain.geometry.setDrawRange(0, 2 * Math.round((rain.geometry.attributes.tail.count / 2) * (0.35 + 0.65 * w.rain)));
  }
  // 時間（毫秒）與天氣代碼 → 更新天色，傳回 day／dawn／dusk／night
  function setEnv({ time, code }) {
    const p = sunAt(time, data.origin[0], data.origin[1]), key = `${p.alt.toFixed(1)}|${p.az.toFixed(0)}|${code}`;
    if (key !== envKey) { envKey = key; env = { ...p, w: skyOf(code) }; applyEnv(); placeStatic(); }
    return p.alt >= 6 ? "day" : p.alt < -6 ? "night" : p.am ? "dawn" : "dusk";
  }

  // ---------------------------------------------------------------- 視角
  const cx = (box.x0 + box.x1) / 2, cz = (box.z0 + box.z1) / 2;
  // 直式畫面左右較窄，鏡頭拉遠
  const fit = () => Math.min(2.4, Math.max(1, 1.4 / cam.aspect));
  function fly(target, offset, jump) {
    const to = new T.Vector3(...target), pos = to.clone().add(new T.Vector3(...offset));
    if (jump || REDUCED.matches) { ctl.target.copy(to); cam.position.copy(pos); tween = null; return; }
    tween = { t: 0, a: cam.position.clone(), b: pos, ta: ctl.target.clone(), tb: to };
  }
  function mode({ big, underwater, edge }) {
    scale = big ? BIG : 1;
    under.visible = !!underwater;
    border.visible = !!edge && !underwater;
    water.visible = sky.visible = !underwater;
    applyEnv();
    placeStatic(); placeRotors();
  }
  function setView(name, jump = false) {
    const f = fit(), wide = Math.max(box.x1 - box.x0, (box.z1 - box.z0) * 1.1, 4000);
    if (name === "oss") {
      const was = scale; mode({});
      const k = Math.min(1.7, f) * big;
      fly(oss ? [-95, 22, 170] : [-60, hubMax * 0.6, 120], [310 * k, 183 * k, -565 * k], jump || was !== 1);
    } else if (name === "under") { // 從變電站附近低角度看，基礎和海纜才看得清楚
      const was = !under.visible;
      mode({ big: true, underwater: true, edge: true });
      const k = Math.min(1.7, f) * big;
      fly([-150, oss ? -40 : 20, oss ? 420 : 200], [560 * k, 330 * k, -1050 * k], jump || was);
    } else {
      const was = under.visible || scale === 1;
      mode({ big: true, edge: true });
      const d = wide * 0.82 * f;
      fly([cx, 0, cz + wide * 0.1], [-d * 0.2, d * 0.48, d], jump || was);
    }
  }
  // 記下現在的鏡頭（正在飛的話取終點）和顯示方式，之後可以回到同一個畫面
  const pose = () => ({ at: (tween ? tween.tb : ctl.target).clone(), cam: (tween ? tween.b : cam.position).clone(), big: scale !== 1, underwater: under.visible, edge: border.visible });
  function setPose(p) {
    const same = p.big === (scale !== 1) && p.underwater === under.visible;
    mode(p);
    fly(p.at.toArray(), p.cam.clone().sub(p.at).toArray(), !same);
  }
  function focus(id) {
    const t = find(id);
    if (!t) return;
    selected = t;
    if (t.kind === "ship") {
      const far = !under.visible && scale !== 1;
      if (far) mode({});
      const d = Math.max(95, t.len * 2.4 * scale) * Math.min(1.7, fit());
      const a = Math.PI - (t.hdg * Math.PI) / 180 + 0.8; // 從船頭側前方看
      return fly([t.x, t.top * scale * 0.4, t.z], [Math.sin(a) * d, d * 0.35, Math.cos(a) * d], far);
    }
    if (under.visible) { // 水下透視時留在水下看基礎
      const k = Math.min(1.7, fit()) * big, a = yaw + 0.55;
      return fly([t.x, -10 - (SEABED - 100) * 0.4, t.z], [Math.sin(a) * 620 * k, 190 * k, Math.cos(a) * 620 * k]);
    }
    if (t.kind === "oss") return setView("oss");
    const far = scale !== 1; mode({});
    const k = Math.min(1.7, fit()) * (t.top / 110), a = yaw + 0.55; // 從上風處稍偏側面看
    fly([t.x, t.top * 0.68, t.z], [Math.sin(a) * 330 * k, 60 * k, Math.cos(a) * 330 * k], far);
  }

  // ---------------------------------------------------------------- 風、畫質、迴圈
  // wd＝風從哪裡來（度），v＝輪轂高度附近風速；轉速依葉尖速比 8、葉尖速度上限 90 m/s 粗估
  let windKey = "";
  function setWind({ wd, v, idle }) { // idle＝還沒發電，葉片不轉
    if (windKey === (windKey = `${wd}|${v}|${idle}`)) return;
    const r = ((wd ?? 45) * Math.PI) / 180;
    yaw = Math.atan2(Math.sin(r), -Math.cos(r));
    for (const g of groups) {
      const m = g.model;
      g.omega = idle ? 0 : v == null ? 0.6 : v < m.cut_in || v >= m.cut_out ? 0 : Math.min(8 * v, 90) / (m.rotor_m / 2);
    }
    placeStatic(); placeRotors();
  }
  function resize() {
    W = root.clientWidth || 1; H = root.clientHeight || 1;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, LEVELS[level].ratio));
    renderer.setSize(W, H);
    cam.aspect = W / H;
    applyInset();
  }
  // 面板蓋住右邊或下面時，把畫面中心移到露出的部分
  function applyInset() {
    if (inset.right || inset.bottom) cam.setViewOffset(W, H, inset.right / 2, inset.bottom / 2, W, H);
    else cam.clearViewOffset();
  }
  function setInset(right, bottom) {
    if (inset.right === right && inset.bottom === bottom) return;
    inset.right = right; inset.bottom = bottom;
    applyInset();
  }
  function tune(ms) { // 平均低於約 28 fps 就降一級
    if (quality !== "auto" || level >= 2 || ms > 1000) return;
    if (dt.skip > 0) { dt.skip--; return; }
    dt.sum += ms; dt.n++;
    if (dt.n < 45) return;
    if (dt.sum / dt.n > 36) { level++; resize(); dt.skip = 20; }
    dt.sum = dt.n = 0;
  }
  function frame(ts) {
    raf = requestAnimationFrame(frame);
    const ms = last ? ts - last : 16; last = ts;
    tune(ms);
    const s = Math.min(ms, 100) / 1000;
    if (tween) {
      tween.t = Math.min(1, tween.t + s / 1.4);
      const k = tween.t * tween.t * (3 - 2 * tween.t);
      cam.position.lerpVectors(tween.a, tween.b, k);
      ctl.target.lerpVectors(tween.ta, tween.tb, k);
      if (tween.t >= 1) tween = null;
    }
    // 平移時不要離開風場太遠
    ctl.target.x = Math.min(box.x1 + 7000, Math.max(box.x0 - 7000, ctl.target.x));
    ctl.target.z = Math.min(box.z1 + 7000, Math.max(box.z0 - 7000, ctl.target.z));
    ctl.update();
    if (cam.position.y < 8) cam.position.y = 8;
    const dist = cam.position.distanceTo(ctl.target);
    cam.near = Math.min(60, Math.max(1, dist / 300));
    cam.updateProjectionMatrix();
    const W3 = under.visible ? null : env.w, thick = W3 ? Math.max(W3.fog, W3.rain * 0.45) : 0; // 霧、雨：看不遠，但鏡頭對著的東西還看得到
    scene.fog.near = mix(Math.max(1500, dist * 1.1), dist * 0.55, thick); scene.fog.far = mix(Math.min(75000, Math.max(9000, dist * 4)), Math.max(1300, dist * 2.3), thick);
    // 天空和海面跟著鏡頭走，看不到邊界
    sky.position.set(cam.position.x, 0, cam.position.z);
    water.position.set(cam.position.x, 0, cam.position.z);
    if (rain.visible) { // 雨絲往下風處斜；「減少動態效果」時靜止
      const u = rain.material.uniforms;
      if (!REDUCED.matches) u.t.value = clock % 900;
      u.k.value = Math.max(1, cam.near / 5); u.slant.value.set(-Math.sin(yaw) * 0.22, -Math.cos(yaw) * 0.22);
    }
    if (!REDUCED.matches) {
      clock += s;
      for (const g of groups) g.spin = (g.spin + g.omega * s) % (Math.PI * 2);
      water.material.uniforms.time.value = 14 + clock * 0.6;
      // 雷雨：每隔 8～18 秒一次柔和的閃光，不連閃
      if (env.w.thunder && !under.visible) {
        if (!flashAt) flashAt = clock + 8 + Math.random() * 10;
        if (clock > flashAt) { flash = 1; flashAt = 0; }
      }
      if (flash > 0) { flash = Math.max(0, flash - s / 0.6); sky.material.uniforms.flash.value = flash * 0.7; hemi.intensity = hemiBase + flash * 1.2; }
      placeRotors();
    }
    renderer.render(scene, cam);
    placePills();
    api.onFrame?.(Math.atan2(cam.position.x - ctl.target.x, cam.position.z - ctl.target.z), [data.origin[0] + ctl.target.x / kx, data.origin[1] - ctl.target.z / kz]);
  }
  function start() {
    if (running) return;
    running = true; last = 0; dt.sum = dt.n = 0; dt.skip = 20;
    resize();
    raf = requestAnimationFrame(frame);
  }
  function stop() { running = false; cancelAnimationFrame(raf); }
  const ro = new ResizeObserver(() => { if (running) resize(); });
  ro.observe(root);
  // 換風場時整個丟掉重建，釋放顯示記憶體
  function dispose() {
    stop(); ro.disconnect(); ctl.dispose();
    api.onLost = api.onFrame = null;
    scene.traverse((o) => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose?.(); if (o.isInstancedMesh) o.dispose(); });
    water.material.uniforms.normalSampler.value.dispose();
    renderer.dispose(); renderer.forceContextLoss();
    el.remove(); labels.remove();
  }

  const api = { start, stop, dispose, setView, pose, setPose, focus, setWind, setEnv, setShips, setInset, select: (id) => select(find(id)),
    info: () => ({ level, scale, calls: renderer.info.render.calls, tris: renderer.info.render.triangles, spin: groups[0].spin, omega: groups[0].omega, groups: groups.map((g) => [g.model.name, g.list.length]), yaw, cam: cam.position.toArray(), selected: selected?.id || null,
      ships: ships.size, sun: env, lamps: lamps.visible, rain: rain.visible, screen: (id) => { const t = find(id); v3.set(t.x, t.top * scale * 0.7, t.z).project(cam); return [((v3.x + 1) / 2) * W, ((1 - v3.y) / 2) * H]; } }) };
  resize();
  return api;
}
