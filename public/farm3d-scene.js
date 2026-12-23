// 3D 檢視的場景（Three.js）：海面、天空、風機、海上變電站、水下示意。
// 只管畫面；資料與面板在 farm3d.js，使用者按下「3D 檢視」才載入這個檔案和 Three.js。
// 座標：1 單位＝1 公尺，原點在海上變電站，x 往東、z 往南、y 往上。
// 風機的位置、轉子直徑依資料；變電站外型、基礎外型、水深都是示意。
import * as T from "three";
import { Water } from "three/addons/objects/Water.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const BIG = 2.5;      // 全場、水下透視時設備放大倍率（照實際比例在幾公里外看不到）
const SKY_HAZE = "#c3d0d9", DARK = "#0d141b";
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

function turbineGeometries(model, fnd) {
  const hub = model.hub_m;
  const base = new Parts().jacket(fnd.legs, 17, 8, -fnd.depth, 17, 0.8, 4).box(17, 1.4, 17, YEL, 0, 17.6, 0).rail(8.5, 8.5, 18.3)
    .at(new T.CylinderGeometry(3.3, 3.6, 6, 20), YEL, 0, 21, 0)
    .at(new T.CylinderGeometry(2.1, 3.2, hub - 26, 24), WHITE, 0, 24 + (hub - 26) / 2, 0).build();
  // 機艙：原點在塔頂，+z 朝上風處
  const rx = new T.Matrix4().makeRotationX(Math.PI / 2).setPosition(0, 0, 3.6);
  const nacelle = new Parts().box(6, 6, 11, WHITE, 0, 0.6, -3.5).box(4, 1.2, 5, LIGHT, 0, 4.1, -5)
    .add(new T.CylinderGeometry(3.7, 3.7, 3.4, 28), WHITE, rx).build();
  const blade = bladeGeometry(model.rotor_m / 2), rotor = new Parts();
  rotor.add(new T.SphereGeometry(2.6, 16, 12), WHITE, new T.Matrix4().makeScale(1, 1, 1.25));
  for (let k = 0; k < 3; k++) rotor.add(blade, WHITE, new T.Matrix4().makeRotationZ((k * 2 * Math.PI) / 3));
  // 基樁：從海床往下打進土裡（只在水下透視顯示）
  const pile = new Parts();
  for (let k = 0; k < fnd.legs; k++) {
    const a = ((k + 0.5) * 2 * Math.PI) / fnd.legs, x = Math.sin(a) * 17, z = Math.cos(a) * 17;
    pile.bar([x, -fnd.depth + 1, z], [x, -fnd.depth - fnd.pile, z], 1.3, GREY, 8);
  }
  return { base, nacelle, rotor: rotor.build(), pile: pile.build() };
}

// 海上變電站（通用外型，不是實際樣貌）
function substationGeometry(depth) {
  const o = new Parts().jacket(4, 34, 21, -depth, 20, 1.3, 3);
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

function skyDome() {
  return new T.Mesh(new T.SphereGeometry(90000, 32, 20), new T.ShaderMaterial({
    side: T.BackSide, depthWrite: false, fog: false,
    vertexShader: "varying vec3 p; void main(){ p = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    fragmentShader: `varying vec3 p;
      float h(vec2 a){ return fract(sin(dot(a, vec2(127.1, 311.7))) * 43758.5); }
      float n(vec2 a){ vec2 i = floor(a), f = fract(a); f = f*f*(3.-2.*f);
        return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
      float fb(vec2 a){ float v = 0., k = .5; for (int i = 0; i < 4; i++) { v += k*n(a); a *= 2.1; k *= .5; } return v; }
      void main(){ float y = max(normalize(p).y, 0.);
        vec3 c = mix(vec3(.77,.82,.855), vec3(.2,.38,.6), smoothstep(0., .3, y));
        float k = smoothstep(.45, .75, fb(p.xz / (y + .12) * 1.3));
        gl_FragColor = vec4(mix(c, vec3(.72,.76,.8), k * .55 * smoothstep(0., .2, y)), 1.); }`,
  }));
}

// ---------------------------------------------------------------- 場景
export function createScene(root, data, { quality = "auto", mobile = false, onSelect = () => {} } = {}) {
  const lat0 = data.oss[1], kx = 111320 * Math.cos((lat0 * Math.PI) / 180), kz = 110800;
  const xz = ([lon, lat]) => [(lon - data.oss[0]) * kx, -(lat - data.oss[1]) * kz];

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
  scene.fog = new T.Fog(SKY_HAZE, 1500, 9000);
  const cam = new T.PerspectiveCamera(38, 1, 1, 200000);
  const ctl = new OrbitControls(cam, renderer.domElement);
  Object.assign(ctl, { enableDamping: true, dampingFactor: 0.08, screenSpacePanning: false, maxPolarAngle: 1.52, minDistance: 90, maxDistance: 40000, zoomSpeed: 0.8 });

  scene.add(new T.HemisphereLight("#e3efff", "#4c6a86", 2));
  const sunDir = new T.Vector3(0.55, 0.75, -0.55).normalize();
  const sun = new T.DirectionalLight("#fff4e2", 3.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  scene.add(sun);

  const sky = skyDome();
  scene.add(sky);
  const water = new Water(new T.PlaneGeometry(180000, 180000), {
    textureWidth: mobile ? 512 : 1024, textureHeight: mobile ? 512 : 1024, waterNormals: waterNormals(),
    sunDirection: sunDir, sunColor: "#8a8f94", waterColor: "#0b3f66", distortionScale: 2.6, fog: true,
  });
  water.rotation.x = -Math.PI / 2;
  water.material.uniforms.size.value = 1.6;
  scene.add(water);
  const mirror = water.onBeforeRender;
  const things = new T.Group(); // 會被倒映的物件
  scene.add(things);
  water.onBeforeRender = (...a) => { // 低畫質：倒影只畫天空
    const v = things.visible;
    if (!LEVELS[level].objects) things.visible = false;
    mirror.apply(water, a);
    things.visible = v;
  };

  // 風機：所有風機共用三個零件（底座＋塔、機艙、轉子），用 instancing 一次畫完
  const solid = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, side: T.DoubleSide });
  const geo = turbineGeometries(data.model, data.foundation), N = data.turbines.length;
  const inst = (g) => { const m = new T.InstancedMesh(g, solid, N); m.frustumCulled = false; things.add(m); return m; };
  const mBase = inst(geo.base), mNac = inst(geo.nacelle), mRot = inst(geo.rotor);
  const items = data.turbines.map((t, i) => {
    const [x, z] = xz(t.coord);
    return { id: t.id, kind: "turbine", x, z, top: data.model.hub_m, phase: ((i * 137.5) % 120) * (Math.PI / 180) };
  });
  const oss = new T.Mesh(substationGeometry(data.foundation.depth), solid);
  oss.rotation.y = -0.35;
  oss.castShadow = oss.receiveShadow = true;
  things.add(oss);
  const ossItem = { id: "oss", kind: "oss", x: 0, z: 0, top: 56 };
  const all = [...items, ossItem];

  // 風場邊界（全場、水下透視）與水下示意
  const ring = data.ring.map(xz);
  const tube = (pts, y, r, color, parent) => {
    const path = new T.CurvePath();
    for (let i = 1; i < pts.length; i++) {
      const a = new T.Vector3(pts[i - 1][0], y, pts[i - 1][1]), b = new T.Vector3(pts[i][0], y, pts[i][1]);
      if (a.distanceTo(b) > 1) path.add(new T.LineCurve3(a, b));
    }
    if (path.curves.length) parent.add(new T.Mesh(new T.TubeGeometry(path, Math.max(8, pts.length * 6), r, 5), new T.MeshBasicMaterial({ color })));
  };
  // 水深、入土深度和設備用同一個倍率放大，比例才對
  const SEABED = data.foundation.depth * BIG, SOIL = (data.foundation.pile + 8) * BIG;
  const border = new T.Group(), under = new T.Group();
  tube(ring, 6, 24, "#9887ef", border);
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
  for (const c of data.cables) tube(c.map(xz), -SEABED + 5, 4, "#e08fd0", under);
  // 送出方向：只畫出風場外幾公里
  const out = [];
  for (const p of data.route.map(xz)) { out.push(p); if (Math.hypot(...p) > 6000) break; }
  tube(out, -SEABED + 9, 7, "#ffe08a", under);
  const piles = new T.InstancedMesh(geo.pile, solid, N);
  piles.frustumCulled = false;
  items.forEach((t, i) => piles.setMatrixAt(i, new T.Matrix4().makeScale(BIG, BIG, BIG).setPosition(t.x, 0, t.z)));
  under.add(piles);
  const grid = new T.GridHelper(120000, 60, "#1d2c38", "#17232d");
  grid.position.y = -SEABED - SOIL - 20;
  under.add(grid);

  // ---------------------------------------------------------------- 狀態
  let level = quality === "auto" ? (mobile ? 1 : 0) : Math.min(2, Math.max(0, +quality || 0));
  let scale = 1, yaw = Math.PI * 0.75, omega = 0.6, spin = 0, clock = 0;
  let running = false, raf = 0, last = 0, tween = null, selected = null, hover = null, W = 1, H = 1;
  const inset = { right: 0, bottom: 0 };
  const dt = { sum: 0, n: 0, skip: 20 };
  const mat = new T.Matrix4(), yawM = new T.Matrix4(), tmp = new T.Matrix4(), v3 = new T.Vector3();

  function placeStatic() {
    const S = new T.Matrix4().makeScale(scale, scale, scale);
    yawM.makeRotationY(yaw);
    items.forEach((t, i) => {
      mBase.setMatrixAt(i, mat.copy(S).setPosition(t.x, 0, t.z));
      mNac.setMatrixAt(i, mat.multiplyMatrices(yawM, S).setPosition(t.x, data.model.hub_m * scale, t.z));
    });
    mBase.instanceMatrix.needsUpdate = mNac.instanceMatrix.needsUpdate = true;
    oss.scale.setScalar(scale);
    sun.position.copy(sunDir).multiplyScalar(600 * scale);
    const s = 75 * scale;
    Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 100 * scale, far: 1200 * scale });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.normalBias = 0.15 * scale;
    renderer.shadowMap.needsUpdate = true;
  }
  function placeRotors() {
    const fx = Math.sin(yaw) * 7 * scale, fz = Math.cos(yaw) * 7 * scale;
    items.forEach((t, i) => {
      // 從上風處看是順時針轉
      mat.copy(yawM).multiply(tmp.makeRotationZ(-(spin + t.phase))).scale(v3.set(scale, scale, scale));
      mRot.setMatrixAt(i, mat.setPosition(t.x + fx, data.model.hub_m * scale, t.z + fz));
    });
    mRot.instanceMatrix.needsUpdate = true;
  }

  // 標籤：選取的、滑鼠指到的、海上變電站、送出方向
  const pills = {};
  function pill(key, text, x, y, z, on) {
    let el = pills[key];
    if (!on) { if (el) el.hidden = true; return; }
    if (!el) { el = pills[key] = document.createElement("div"); el.className = `v3-pill ${key}`; el.append(document.createElement("span")); labels.append(el); }
    if (el.textContent !== text) el.firstChild.textContent = text;
    v3.set(x, y, z).project(cam);
    el.hidden = v3.z > 1 || Math.abs(v3.x) > 1.05 || Math.abs(v3.y) > 1.05;
    // 靠右邊時標籤往左放，才不會被切掉
    el.classList.toggle("left", v3.x > 0.55);
    el.style.transform = `translate(${((v3.x + 1) / 2) * W}px, ${((1 - v3.y) / 2) * H}px)`;
  }
  const nameOf = (t) => (t.kind === "oss" ? "海上變電站" : `風機 ${t.id}`);
  function placePills() {
    const p = (key, t, on) => pill(key, t ? nameOf(t) : "", t?.x, (t?.top || 0) * scale + 12 * scale, t?.z, on && !!t);
    p("oss", ossItem, selected !== ossItem);
    p("sel", selected, true);
    p("hov", hover, hover !== selected && hover !== ossItem);
    const e = out[out.length - 1];
    pill("out", `送往${data.gridName} →`, e[0], -SEABED + 40, e[1], under.visible);
  }

  // 找離游標最近的風機／變電站（把塔身投影到畫面上，算點到線段的距離）
  function pickAt(cx, cy, r) {
    const b = renderer.domElement.getBoundingClientRect(), px = cx - b.left, py = cy - b.top;
    let best = null, bd = r;
    for (const t of all) {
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
  el.addEventListener("pointerup", (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
    select(pickAt(e.clientX, e.clientY, e.pointerType === "mouse" ? 16 : 28));
  });
  el.addEventListener("webglcontextlost", (e) => { e.preventDefault(); stop(); api.onLost?.(); });

  function select(t) {
    selected = t; hover = null;
    onSelect(t && { id: t.id, kind: t.kind });
  }

  // ---------------------------------------------------------------- 視角
  const cx = ring.reduce((a, p) => a + p[0], 0) / ring.length, cz = ring.reduce((a, p) => a + p[1], 0) / ring.length;
  const xs = ring.map((p) => p[0]), zs = ring.map((p) => p[1]);
  const box = { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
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
    border.visible = !!edge;
    water.visible = sky.visible = !underwater;
    scene.fog.color.set(underwater ? DARK : SKY_HAZE);
    placeStatic(); placeRotors();
  }
  function setView(name, jump = false) {
    const f = fit(), wide = box.x1 - box.x0;
    if (name === "oss") {
      const was = scale; mode({});
      const k = Math.min(1.7, f);
      fly([-95, 22, 170], [310 * k, 183 * k, -565 * k], jump || was !== 1);
    } else if (name === "under") { // 從變電站附近低角度看，基礎和海纜才看得清楚
      const was = !under.visible;
      mode({ big: true, underwater: true, edge: true });
      const k = Math.min(1.7, f);
      fly([-150, -40, 420], [560 * k, 330 * k, -1050 * k], jump || was);
    } else {
      const was = under.visible || scale === 1;
      mode({ big: true, edge: true });
      const d = wide * 0.82 * f;
      fly([cx, 0, cz + 1500], [-d * 0.2, d * 0.48, d], jump || was);
    }
  }
  function focus(id) {
    const t = all.find((q) => q.id === id);
    if (!t) return;
    selected = t;
    if (under.visible) { // 水下透視時留在水下看基礎
      const k = Math.min(1.7, fit()), a = yaw + 0.55;
      return fly([t.x, -10, t.z], [Math.sin(a) * 620 * k, 190 * k, Math.cos(a) * 620 * k]);
    }
    if (t.kind === "oss") return setView("oss");
    const far = scale !== 1; mode({});
    const k = Math.min(1.7, fit()), a = yaw + 0.55; // 從上風處稍偏側面看
    fly([t.x, 75, t.z], [Math.sin(a) * 330 * k, 60 * k, Math.cos(a) * 330 * k], far);
  }

  // ---------------------------------------------------------------- 風、畫質、迴圈
  // wd＝風從哪裡來（度），v＝輪轂高度附近風速；轉速依葉尖速比 8、葉尖速度上限 90 m/s 粗估
  let windKey = "";
  function setWind({ wd, v }) {
    if (windKey === (windKey = `${wd}|${v}`)) return;
    const r = ((wd ?? 45) * Math.PI) / 180, R = data.model.rotor_m / 2;
    yaw = Math.atan2(Math.sin(r), -Math.cos(r));
    omega = v == null ? 0.6 : v < data.model.cut_in || v >= data.model.cut_out ? 0 : Math.min(8 * v, 90) / R;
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
    ctl.target.x = Math.min(box.x1 + 3000, Math.max(box.x0 - 3000, ctl.target.x));
    ctl.target.z = Math.min(box.z1 + 3000, Math.max(box.z0 - 3000, ctl.target.z));
    ctl.update();
    if (cam.position.y < 8) cam.position.y = 8;
    const dist = cam.position.distanceTo(ctl.target);
    cam.near = Math.min(60, Math.max(1, dist / 300));
    cam.updateProjectionMatrix();
    scene.fog.near = Math.max(1500, dist * 1.1); scene.fog.far = Math.min(75000, Math.max(9000, dist * 4));
    // 天空和海面跟著鏡頭走，看不到邊界
    sky.position.set(cam.position.x, 0, cam.position.z);
    water.position.set(cam.position.x, 0, cam.position.z);
    if (!REDUCED.matches) {
      clock += s; spin = (spin + omega * s) % (Math.PI * 2);
      water.material.uniforms.time.value = 14 + clock * 0.6;
      placeRotors();
    }
    renderer.render(scene, cam);
    placePills();
    api.onFrame?.(Math.atan2(cam.position.x - ctl.target.x, cam.position.z - ctl.target.z));
  }
  function start() {
    if (running) return;
    running = true; last = 0; dt.sum = dt.n = 0; dt.skip = 20;
    resize();
    raf = requestAnimationFrame(frame);
  }
  function stop() { running = false; cancelAnimationFrame(raf); }
  new ResizeObserver(() => { if (running) resize(); }).observe(root);

  const api = { start, stop, setView, focus, setWind, setInset, select: (id) => select(all.find((t) => t.id === id) || null),
    info: () => ({ level, scale, calls: renderer.info.render.calls, tris: renderer.info.render.triangles, spin, omega, yaw, cam: cam.position.toArray(), selected: selected?.id || null,
      screen: (id) => { const t = all.find((q) => q.id === id); v3.set(t.x, t.top * scale * 0.7, t.z).project(cam); return [((v3.x + 1) / 2) * W, ((1 - v3.y) / 2) * H]; } }) };
  resize();
  return api;
}
