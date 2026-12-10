#!/usr/bin/env python3
"""產生併網點、電力流向路線與風機機型資料。

讀：
  data/raw/grid/taipower_grid_points_2026-12-08.csv   併網點與可用容量（使用者提供的台電資料整理）
  data/raw/grid/taipower_corridors_2026-12-08.csv     共同廊道與併網點的對應、彩虹橋數量
  data/raw/grid/corridors_gps.csv（有的話）            共同廊道 GPS 點位（台電公告），欄位：corridor,zone,seq,lon,lat
  data/raw/grid/farm_power.json                        各風場的機型、台電機組名稱、併網點與依據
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
GP_CSV = os.path.join(RAW, "taipower_grid_points_2026-12-08.csv")
CO_CSV = os.path.join(RAW, "taipower_corridors_2026-12-08.csv")
GPS_CSV = os.path.join(RAW, "corridors_gps.csv")
SRC_NAME = "台電離岸風電併網點與可用容量（2026-12-08 整理）"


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
    pts, region, skipped, prev = {}, "", [], ""
    with open(GP_CSV, encoding="utf-8") as f:
        for row in csv.DictReader(f):
            region = row["區域"] or region
            name = norm(row["併網點"])
            if name.startswith("總量"):
                continue
            if not name:  # 沒有名稱的補充列（例如大潭、通霄底下），不知道屬於哪個點，只記下來
                skipped.append(f"{region} 未命名列（緊接在{prev}之後）{row['電壓層級(kV)']} kV（{float(row['2030-2035年可用容量'] or 0):g}／{float(row['2036-2039年可用容量'] or 0):g} MW）")
                continue
            prev = name
            # 欄名填反了：WGS84_X 是緯度、WGS84_Y 是經度
            lat, lon = row["WGS84_X"], row["WGS84_Y"]
            cap1, cap2 = float(row["2030-2035年可用容量"] or 0), float(row["2036-2039年可用容量"] or 0)
            if not lat or not lon:
                skipped.append(f"{region} {name} {row['電壓層級(kV)']} kV（{cap1:g}／{cap2:g} MW）")
                continue
            lat, lon = float(lat), float(lon)
            assert 21 < lat < 26 and 119 < lon < 123, (name, lat, lon)
            pid = name
            if pid in pts:  # 同名不同列（目前沒有），保險起見加後綴
                pid += f"#{len(pts)}"
            pts[pid] = {
                "id": pid, "name": name, "region": region, "kv": int(float(row["電壓層級(kV)"])),
                "cap_2030_35": cap1, "cap_2036_39": cap2, "lon": round(lon, 6), "lat": round(lat, 6),
                "corridors": [],
            }
    return pts, skipped


def read_corridors(pts):
    """共同廊道 → 併網點的對應。第一列有廊道名稱與彩虹橋數，下面幾列沿用同一條廊道。"""
    rows, cur = [], None
    with open(CO_CSV, encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if (row["區域"] or "").startswith("備註"):
                continue
            if row["共同廊道"]:
                cur = {"name": row["共同廊道"], "region": row["區域"], "points": [],
                       "bridges_actual": row["彩虹橋可用量_實際"], "bridges_planned": row["彩虹橋可用量_台電規劃"]}
                rows.append(cur)
            if cur and row["併網點"]:
                cur["points"].append(norm(row["併網點"]))
    for c in rows:
        for p in c["points"]:
            if p in pts and c["name"] not in pts[p]["corridors"]:
                pts[p]["corridors"].append(c["name"])
    return rows


def read_corridor_gps():
    """台電〈離岸風力區塊開發共同廊道 GPS 點位座標〉整理成的 CSV（還沒有就回傳空的）。"""
    if not os.path.exists(GPS_CSV):
        return []
    polys = {}
    with open(GPS_CSV, encoding="utf-8") as f:
        for row in csv.DictReader(f):
            key = (row["corridor"], row.get("zone") or "")
            polys.setdefault(key, []).append((int(row["seq"]), float(row["lon"]), float(row["lat"])))
    out = []
    for (name, zone), pts in polys.items():
        ring = [[lon, lat] for _, lon, lat in sorted(pts)]
        if ring[0] != ring[-1]:
            ring.append(ring[0])
        out.append({"name": name, "zone": zone, "ring": ring})
    return out


def route_for(fid, farm, gp, cables):
    """風場中心 → 輸出海纜（或海纜廊道）→ 上岸點 → 併網點。回傳 (座標, 依據)。"""
    c0 = centroid(farm["geometry"]["coordinates"][0])
    end = [gp["lon"], gp["lat"]]
    exports = [c for c in cables if c["properties"].get("farm_id") == fid and c["properties"]["kind"] == "export"]
    if exports:
        def length(c):
            g = c["geometry"]["coordinates"]
            return sum(km(g[i], g[i + 1]) for i in range(len(g) - 1))
        line = list(max(exports, key=length)["geometry"]["coordinates"])
        if km(line[0], end) < km(line[-1], end):
            line.reverse()  # 由海上往岸上
        return [c0] + line + [end], "export_cable"
    corridors = [c for c in cables if c["properties"].get("farm_id") == fid and c["properties"]["kind"] == "corridor"]
    if corridors:
        ring = max(corridors, key=lambda c: len(c["geometry"]["coordinates"][0]))["geometry"]["coordinates"][0]
        land = min(ring, key=lambda p: km(p, end))
        sea = max(ring, key=lambda p: km(p, end))
        return [c0, sea, land, end], "cable_corridor"
    return [c0, end], "straight"


def main():
    pts, skipped = read_grid_points()
    corridors = read_corridors(pts)
    gps = read_corridor_gps()
    cfg = json.load(open(os.path.join(RAW, "farm_power.json"), encoding="utf-8"))
    farms = {f["properties"]["id"]: f for f in json.load(open(os.path.join(ROOT, "data", "windfarms.geojson"), encoding="utf-8"))["features"]}
    cables = json.load(open(os.path.join(ROOT, "data", "cables.geojson"), encoding="utf-8"))["features"]

    feats = []
    for p in pts.values():
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [p["lon"], p["lat"]]},
                      "properties": {"kind": "grid_point", "id": p["id"], "name": p["name"], "region": p["region"], "kv": p["kv"],
                                     "cap_2030_35": p["cap_2030_35"], "cap_2036_39": p["cap_2036_39"],
                                     "corridors": "、".join(p["corridors"]), "source": SRC_NAME}})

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
        coords, route_basis = route_for(fid, farms[fid], gp, cables)
        nearest = min(pts.values(), key=lambda q: km(coords[0], [q["lon"], q["lat"]]))
        feats.append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[round(x, 5), round(y, 5)] for x, y in coords]},
                      "properties": {"kind": "route", "farm_id": fid, "farm": farms[fid]["properties"]["name"], "grid": gp["id"],
                                     "grid_basis": c["grid_basis"], "route_basis": route_basis}})
        power["farms"][fid] = {k: c[k] for k in ("units", "taipower", "grid", "grid_basis", "grid_note", "online") if k in c}
        if c.get("taipower_share_with"):
            power["farms"][fid]["taipower_share_with"] = c["taipower_share_with"]
        print(f"{fid:10s} → {gp['id']:8s} {c['grid_basis']:8s} 路線 {route_basis:14s}（離風場最近的表列併網點：{nearest['id']}）")

    for g in gps:
        feats.append({"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [g["ring"]]},
                      "properties": {"kind": "corridor", "name": g["name"], "zone": g["zone"],
                                     "source": "台電〈離岸風力區塊開發共同廊道 GPS 點位座標〉"}})
    meta = {"corridors": corridors, "skipped_points": skipped, "source": SRC_NAME}
    out = {"type": "FeatureCollection", "meta": meta, "features": feats}
    with open(os.path.join(ROOT, "data", "grid.geojson"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(ROOT, "data", "power.json"), "w", encoding="utf-8") as f:
        json.dump(power, f, ensure_ascii=False, indent=1)
    print(f"併網點 {len(pts)} 個（沒有座標 {len(skipped)} 列）、路線 {len(power['farms'])} 條、廊道多邊形 {len(gps)} 個")
    for s in skipped:
        print("  沒有座標：", s)


if __name__ == "__main__":
    main()
