#!/usr/bin/env python3
"""產生併網點、電力流向路線與風機機型資料。

讀：
  data/raw/grid/grid_points.csv                        併網點：有公開文件寫到的 5 處，座標為地圖搜尋結果
  data/raw/grid/taipower_corridor_gps_2023-11.csv      共同廊道 GPS 點位（台電公告第二版，tools/extract_corridor_gps.py 從 PDF 轉出）
  data/raw/grid/farm_power.json                        各風場的機型、台電機組名稱、併網點與依據
  data/raw/grid/oss.json                               沒有輸出海纜座標的風場的海上變電站位置（衛星偵測等）
  data/windfarms.geojson、data/cables.geojson
寫：
  data/grid.geojson   併網點（Point）、風場到併網點的路線（LineString）、共同廊道（Polygon，有 GPS 資料時）
  data/power.json     風機機型規格與各風場的機型組成、台電機組對應

用法：python tools/build_grid.py
"""
import csv
import json
import math
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw", "grid")
GP_CSV = os.path.join(RAW, "grid_points.csv")
GPS_CSV = os.path.join(RAW, "taipower_corridor_gps_2023-11.csv")
GPS_SRC = "台電〈離岸風力區塊開發共同廊道 GPS 點位座標〉第二版（112 年 11 月，經濟部經能字第 11258024960 號函准予修正）"
# 彰化北側、南側廊道是另一份較早的公告：只有外圍 A～D 四點（TWD97 經緯度），沒有案場劃分
CH_CSV = os.path.join(RAW, "taipower_changhua_corridors_2017.csv")
CH_SRC = "台電公告〈彰化離岸風電海纜上岸共同廊道範圍〉（依經濟部 106 年 8 月 2 日經能字第 10602611030 號函）"
SRC_NAME = "座標：地圖搜尋結果，已和台電〈變電所電磁場資訊〉（政府資料開放平台）的所在地路名與衛星影像核對"
EMF_URL = "https://data.gov.tw/dataset/16877"


def norm(name):
    """統一併網點名稱：去空白（兩張表寫法不同，例如「朝山D/S」與「朝山 D/S」）。"""
    return re.sub(r"\s+", "", name or "")


def km(a, b):
    """兩點距離（公里），a、b 為 [lon, lat]。"""
    kx = 111.32 * math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * 110.57)


def centroid(ring):
    r = ring[:-1] if ring[0] == ring[-1] else ring
    return [round(sum(c[0] for c in r) / len(r), 5), round(sum(c[1] for c in r) / len(r), 5)]


def read_grid_points():
    """併網點：只收有公開文件寫到的變電所（named_in），座標為地圖搜尋結果。"""
    pts = {}
    with open(GP_CSV, encoding="utf-8") as f:
        for row in csv.DictReader(f):
            lon, lat = float(row["lon"]), float(row["lat"])
            assert 21 < lat < 26 and 119 < lon < 123, (row["id"], lat, lon)
            pts[norm(row["id"])] = {"id": norm(row["id"]), "name": row["name"], "address": row["address"],
                                    "named_in": row["named_in"], "coord_basis": row["coord_basis"],
                                    "lon": round(lon, 6), "lat": round(lat, 6)}
    return pts


def read_corridor_gps():
    """共同廊道 GPS 點位 → 多邊形：廊道外圍（A、B、C、D）、竹南各區的廊道邊界（1A～3D）、各案場範圍（a、b、c、d）。
    A、B（a、b）在上岸端，C、D（c、d）在 20 m 等深線。安風另有 E 點（大安溪口海堤內可上岸），記在屬性裡。"""
    groups, srcs = {}, {}
    for path, src in ((GPS_CSV, GPS_SRC), (CH_CSV, CH_SRC)):
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as f:
            for row in csv.DictReader(f):
                key = (row["corridor"], row["zone"], row["part"])
                lon, lat = row.get("lon_use") or row["lon"], row.get("lat_use") or row["lat"]
                groups.setdefault(key, {})[row["corner"]] = [float(lon), float(lat)]
                srcs[key] = src
    lanes = {}
    for (name, zone, part) in groups:
        if part.startswith("lane"):
            lanes[(name, zone)] = lanes.get((name, zone), 0) + 1
    out = []
    for (name, zone, part), pts in groups.items():
        ring = [pts[k] for k in ("ABCD" if part in ("outer", "boundary") else "abcd")]
        ring.append(ring[0])
        props = {"name": name, "zone": zone, "source": srcs[(name, zone, part)]}
        if part == "outer" and srcs[(name, zone, part)] == CH_SRC:
            # 較早的公告只有四角，沒有上岸端／等深線的定義與案場劃分
            props.update({"kind": "corridor", "lanes": 0})
        elif part == "outer":
            props.update({
                "kind": "corridor", "lanes": lanes.get((name, zone), 0),
                "shore_m": round(km(pts["A"], pts["B"]) * 1000), "isobath_m": round(km(pts["C"], pts["D"]) * 1000),
                "length_km": round(km([(pts["A"][0] + pts["B"][0]) / 2, (pts["A"][1] + pts["B"][1]) / 2],
                                      [(pts["C"][0] + pts["D"][0]) / 2, (pts["C"][1] + pts["D"][1]) / 2]), 1),
            })
            if "E" in pts:
                props["extra_landing"] = "另有 E 點：B 點在大安溪口，弧形海堤內土地可規劃為海纜上岸點"
        elif part == "boundary":
            props["kind"] = "corridor_boundary"
        else:
            props.update({"kind": "corridor_lane", "lane": int(part[4:])})
        out.append({"ring": [[round(x, 6), round(y, 6)] for x, y in ring], "props": props})
    return out


OSS_JSON = os.path.join(RAW, "oss.json")


def export_sea_end(fid, cables, end, nearest=False):
    """最長那條輸出海纜在海上的那一端（離併網點較遠的一端）與整條線（由海往岸）。
    nearest：一座風場分兩處登陸（允能）時，只看登陸點離這個併網點最近的那一組。"""
    exports = [c for c in cables if c["properties"].get("farm_id") == fid and c["properties"]["kind"] == "export"]
    if not exports:
        return None, None
    if nearest:
        land = lambda c: min(km(c["geometry"]["coordinates"][0], end), km(c["geometry"]["coordinates"][-1], end))
        near = min(map(land, exports))
        exports = [c for c in exports if land(c) < near + 0.5]
    def length(c):
        g = c["geometry"]["coordinates"]
        return sum(km(g[i], g[i + 1]) for i in range(len(g) - 1))
    line = list(max(exports, key=length)["geometry"]["coordinates"])
    if km(line[0], end) < km(line[-1], end):
        line.reverse()
    return line[0], line


def oss_for(fid, farm, gp, cables, manual, nearest=False):
    """光點的起點：海上變電站。回傳 (座標, 依據代碼, 說明)。
    1. oss.json 有的（衛星影像偵測、業者附圖）；2. 輸出海纜在海上的端點（布告座標，海纜都從變電站出發）；
    3. 沒有海上變電站的風場（風機串直接上岸）用輸出海纜海上端的風機；4. 都沒有就用風場中心。"""
    end = [gp["lon"], gp["lat"]]
    if fid in manual:
        m = manual[fid]
        return [m["lon"], m["lat"]], m["basis"], m["note"]
    sea, _ = export_sea_end(fid, cables, end, nearest)
    if sea:
        if fid in NO_OSS:
            return sea, "no_oss", NO_OSS[fid]
        return sea, "export_end", "輸出海纜在海上的端點（航船布告／業者通報座標），即海上變電站位置"
    c0 = centroid(farm["geometry"]["coordinates"][0])
    if fid in NO_OSS:
        return c0, "no_oss", NO_OSS[fid]
    return c0, "centroid", "沒有海上變電站資料，用風場中心"


# 沒有海上變電站的風場：風機串直接用輸出海纜上岸
NO_OSS = {
    "formosa1": "海洋示範沒有海上變電站，各組海纜串接風機後直接上岸；起點是最長那條輸出海纜接的第一支風機",
    "haineng": "海能沒有海上變電站，四組內陣列海纜各從一支風機（A01～D01）直接接上岸（TJB）；起點是最長那組的風機",
    "zhongneng": "中能的輸出海纜直接接到風機再逐支串接，沒有海上變電站；起點是最長那條輸出海纜接的風機",
    "yunneng": "允能沒有海上變電站：66 kV 海纜直接送到台西、四湖兩座陸上變電站（Power Technology 等報導）；"
               "Sentinel-2 在風場外 1.5 km 內也沒有找到風機以外的結構物。台西、四湖各 6 條輸出海纜（公司公開的配置圖，示意線），起點是各自最長那條接的風機",
    "tpc1": "台電一期沒有海上變電站：風機由海纜引接後自永興海埔地上岸、轉陸纜接到大城變電所（環評資料）；"
            "Sentinel-2 也沒有找到變電站大小的結構物。4 條輸出海纜（環評書件附圖，示意線），起點是最長那條接的風機",
    "changfang": "彰芳西島沒有海上變電站：66 kV 陣列海纜串接風機，7 條輸出海纜（合計約 210 km）直接上岸（offshoreWIND.biz 報導）；"
                 "Sentinel-2 在風場外 1.5 km 內也沒有找到風機以外的結構物。起點是最長那條輸出海纜（業者附圖，示意線）接的風機",
    "xidao": "西島與彰芳同一套海纜系統，沒有海上變電站；起點是西島輸出海纜（業者附圖，示意線）接的風機",
}
CORRIDOR_OF = {"xidao": "changfang"}  # 西島和彰芳共用施工布告切出的海纜廊道


def corridor_path(ring, a, b, cell_km=0.04):
    """在廊道多邊形裡從 a 走到 b、盡量貼著中線的路徑（經緯度點列）。
    把多邊形切成約 40 m 的格子，每格的成本和離邊界的距離成反比，用最短路徑找出走在廊道中間的線，再化簡。"""
    import heapq
    import numpy as np
    import shapely
    from shapely.geometry import LineString, Polygon
    lat0 = math.radians(sum(p[1] for p in ring) / len(ring))
    kx, ky = 111.32 * math.cos(lat0), 110.57
    to_xy = lambda p: (p[0] * kx, p[1] * ky)
    poly = Polygon([to_xy(p) for p in ring]).buffer(0)
    x0, y0, x1, y1 = poly.bounds
    xs = np.arange(x0 + cell_km / 2, x1, cell_km)
    ys = np.arange(y0 + cell_km / 2, y1, cell_km)
    X, Y = np.meshgrid(xs, ys)
    inside = shapely.contains_xy(poly, X, Y)
    dist = np.where(inside, shapely.distance(poly.boundary, shapely.points(X, Y)), 0)
    if inside.sum() < 2:
        return [a, b]
    iy, ix = np.nonzero(inside)
    def nearest_cell(p):
        x, y = to_xy(p)
        k = int(np.argmin((X[iy, ix] - x) ** 2 + (Y[iy, ix] - y) ** 2))
        return iy[k], ix[k]
    start, goal = nearest_cell(a), nearest_cell(b)
    H, W = inside.shape
    best = {start: 0.0}
    prev = {}
    heap = [(0.0, start)]
    steps = [(dy, dx, math.hypot(dy, dx) * cell_km) for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dy or dx]
    while heap:
        d, u = heapq.heappop(heap)
        if u == goal:
            break
        if d > best.get(u, 1e18):
            continue
        for dy, dx, step in steps:
            v = (u[0] + dy, u[1] + dx)
            if not (0 <= v[0] < H and 0 <= v[1] < W) or not inside[v]:
                continue
            nd = d + step / (dist[v] + 0.01)
            if nd < best.get(v, 1e18):
                best[v] = nd
                prev[v] = u
                heapq.heappush(heap, (nd, v))
    if goal not in prev and goal != start:
        return [a, b]
    cells = [goal]
    while cells[-1] != start:
        cells.append(prev[cells[-1]])
    cells.reverse()
    line = LineString([(xs[c[1]], ys[c[0]]) for c in cells]).simplify(cell_km * 1.5)
    pts = [[x / kx, y / ky] for x, y in line.coords]
    return [a] + pts + [b]


def route_for(fid, farm, gp, cables, oss, oss_basis, nearest=False):
    """海上變電站 → 輸出海纜（或海纜廊道）→ 上岸點 → 併網點。回傳 (座標, 依據)。"""
    end = [gp["lon"], gp["lat"]]
    sea, line = export_sea_end(fid, cables, end, nearest)
    if line:
        # 沒有海上變電站：每個登陸點各從自己那組海纜的風機出發
        return ([oss] if oss_basis != "no_oss" and km(oss, line[0]) > 0.05 else []) + line + [end], "export_cable"
    cid = CORRIDOR_OF.get(fid, fid)
    corridors = [c for c in cables if c["properties"].get("farm_id") == cid and c["properties"]["kind"] in ("corridor", "cable_area")]
    if corridors:
        if nearest:  # 一座風場分送兩個併網點（允能）：各走離自己併網點最近的那條廊道
            ring = min(corridors, key=lambda c: min(km(p, end) for p in c["geometry"]["coordinates"][0]))["geometry"]["coordinates"][0]
        else:
            ring = max(corridors, key=lambda c: len(c["geometry"]["coordinates"][0]))["geometry"]["coordinates"][0]
        land = min(ring, key=lambda p: km(p, end))
        sea = min(ring, key=lambda p: km(p, oss))  # 從變電站（或風場中心）進入廊道最近的一點
        # 廊道是彎的長條：沿廊道中線走，不直接連兩端（直線會切出廊道外）
        mid = corridor_path(ring, sea, land)
        # 沒有海上變電站：光點從海纜離開風場的地方出發
        return ([] if oss_basis == "no_oss" else [oss]) + mid + [end], "cable_corridor"
    return [oss, end], "straight"


def main():
    pts = read_grid_points()
    gps = read_corridor_gps()
    cfg = json.load(open(os.path.join(RAW, "farm_power.json"), encoding="utf-8"))
    farms = {f["properties"]["id"]: f for f in json.load(open(os.path.join(ROOT, "data", "windfarms.geojson"), encoding="utf-8"))["features"]}
    cables = json.load(open(os.path.join(ROOT, "data", "cables.geojson"), encoding="utf-8"))["features"]
    manual = json.load(open(OSS_JSON, encoding="utf-8"))["farms"] if os.path.exists(OSS_JSON) else {}

    feats = []
    for p in pts.values():
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [p["lon"], p["lat"]]},
                      "properties": {"kind": "grid_point", "id": p["id"], "name": p["name"], "address": p["address"],
                                     "named_in": p["named_in"], "coord_basis": p["coord_basis"],
                                     "source": SRC_NAME, "source_url": EMF_URL}})

    power = {"models": cfg["models"], "farms": {}}
    for fid, c in cfg["farms"].items():
        if fid not in farms:
            sys.exit(f"farm_power.json 的 {fid} 不在 windfarms.geojson")
        for m, _ in c["units"]:
            if m not in cfg["models"]:
                sys.exit(f"{fid} 的機型 {m} 沒有規格")
        gp = pts.get(norm(c["grid"]))
        if not gp:
            sys.exit(f"{fid} 的併網點 {c['grid']} 沒有座標")
        oss, oss_basis, oss_note = oss_for(fid, farms[fid], gp, cables, manual, bool(c.get("grid_also")))
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(oss[0], 6), round(oss[1], 6)]},
                      "properties": {"kind": "oss", "farm_id": fid, "farm": farms[fid]["properties"]["name"],
                                     "basis": oss_basis, "note": oss_note}})
        # 主要併網點＋其他併網點（grid_also，依 share 分配發電量）
        targets = [(gp, c.get("grid_share", 1), c["grid_basis"])]
        for extra in c.get("grid_also", []):
            g2 = pts.get(norm(extra["grid"]))
            if not g2:
                sys.exit(f"{fid} 的併網點 {extra['grid']} 沒有座標")
            targets.append((g2, extra["share"], extra.get("basis", c["grid_basis"])))
        if abs(sum(t[1] for t in targets) - 1) > 1e-3:
            sys.exit(f"{fid} 的 grid_share 合計不是 1")
        for g, share, basis in targets:
            coords, route_basis = route_for(fid, farms[fid], g, cables, oss, oss_basis, nearest=len(targets) > 1)
            nearest = min(pts.values(), key=lambda q: km(coords[0], [q["lon"], q["lat"]]))
            feats.append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[round(x, 5), round(y, 5)] for x, y in coords]},
                          "properties": {"kind": "route", "farm_id": fid, "farm": farms[fid]["properties"]["name"], "grid": g["id"], "share": share,
                                         "grid_basis": basis, "route_basis": route_basis, "start_basis": oss_basis}})
            print(f"{fid:10s} → {g['id']:8s} {share:.0%} {basis:8s} 路線 {route_basis:14s} 起點 {oss_basis:12s}（離風場最近的併網點：{nearest['id']}）")
        power["farms"][fid] = {k: c[k] for k in ("units", "taipower", "grid", "grid_share", "grid_also", "grid_basis", "grid_note", "online") if k in c}
        if c.get("taipower_share_with"):
            power["farms"][fid]["taipower_share_with"] = c["taipower_share_with"]

    for g in gps:
        feats.append({"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [g["ring"]]}, "properties": g["props"]})
    meta = {"grid_points_source": SRC_NAME, "grid_points_source_url": EMF_URL}
    out = {"type": "FeatureCollection", "meta": meta, "features": feats}
    with open(os.path.join(ROOT, "data", "grid.geojson"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(ROOT, "data", "power.json"), "w", encoding="utf-8") as f:
        json.dump(power, f, ensure_ascii=False, indent=1)
    print(f"併網點 {len(pts)} 個、路線 {len(power['farms'])} 條、廊道多邊形 {len(gps)} 個")
    for g in gps:
        p = g["props"]
        if p["kind"] == "corridor":
            print(f"  {p['name']}{p['zone']}：{p['lanes']} 個案場、上岸端寬 {p.get('shore_m', '—')} m、20 m 等深線寬 {p.get('isobath_m', '—')} m、長 {p.get('length_km', '—')} km")


if __name__ == "__main__":
    main()
