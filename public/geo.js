// 幾何小工具：在小範圍內用等距圓柱投影換成公尺計算，台灣附近誤差遠小於 500 公尺緩衝。
const Geo = (() => {
  const M_PER_DEG_LAT = 110574;
  const mPerDegLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

  function pointInRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  // 把風場多邊形預先換成以風場中心為原點的公尺座標
  function prepareArea(feature, bufferM) {
    const ring = feature.geometry.coordinates[0];
    const lats = ring.map((c) => c[1]), lons = ring.map((c) => c[0]);
    const lat0 = (Math.min(...lats) + Math.max(...lats)) / 2;
    const lon0 = (Math.min(...lons) + Math.max(...lons)) / 2;
    const kx = mPerDegLon(lat0);
    const local = ring.map(([lon, lat]) => [(lon - lon0) * kx, (lat - lat0) * M_PER_DEG_LAT]);
    const padLat = bufferM / M_PER_DEG_LAT, padLon = bufferM / kx;
    return {
      feature, lat0, lon0, kx, local, bufferM,
      bbox: [Math.min(...lons) - padLon, Math.min(...lats) - padLat, Math.max(...lons) + padLon, Math.max(...lats) + padLat],
    };
  }

  // 回傳 null（不在範圍與緩衝內）或 { inside: bool, distM: number }
  function hitArea(area, lon, lat) {
    const [w, s, e, n] = area.bbox;
    if (lon < w || lon > e || lat < s || lat > n) return null;
    const x = (lon - area.lon0) * area.kx, y = (lat - area.lat0) * M_PER_DEG_LAT;
    if (pointInRing(x, y, area.local)) return { inside: true, distM: 0 };
    let d = Infinity;
    const r = area.local;
    for (let i = 0; i < r.length - 1; i++) d = Math.min(d, segDist(x, y, r[i][0], r[i][1], r[i + 1][0], r[i + 1][1]));
    return d <= area.bufferM ? { inside: false, distM: d } : null;
  }

  function distKm(lon1, lat1, lon2, lat2) {
    const R = 6371, toR = Math.PI / 180;
    const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  function bboxOf(coords) {
    let w = 180, s = 90, e = -180, n = -90;
    for (const [x, y] of coords) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
    return [[w, s], [e, n]];
  }

  // 點到折線（海岸線）的最短距離，公里；在點所在緯度用等距圓柱投影換成公尺
  function distToLineKm(coords, lon, lat) {
    const kx = mPerDegLon(lat);
    let d = Infinity;
    for (let i = 0; i < coords.length - 1; i++) {
      const [ax, ay] = coords[i], [bx, by] = coords[i + 1];
      d = Math.min(d, segDist(0, 0, (ax - lon) * kx, (ay - lat) * M_PER_DEG_LAT, (bx - lon) * kx, (by - lat) * M_PER_DEG_LAT));
    }
    return d / 1000;
  }

  return { prepareArea, hitArea, distKm, bboxOf, distToLineKm };
})();
