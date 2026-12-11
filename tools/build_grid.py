#!/usr/bin/env python3
"""產生併網點、電力流向路線與風機機型資料。

讀：
  data/raw/grid/taipower_grid_points_2026-12-08.csv   併網點與可用容量（使用者提供的台電資料整理）
  data/raw/grid/taipower_corridors_2026-12-08.csv     共同廊道與併網點的對應、彩虹橋數量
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
GP_CSV = os.path.join(RAW, "taipower_grid_points_2026-12-08.csv")
CO_CSV = os.path.join(RAW, "taipower_corridors_2026-12-08.csv")
GPS_CSV = os.path.join(RAW, "taipower_corridor_gps_2023-11.csv")
GPS_SRC = "台電〈離岸風力區塊開發共同廊道 GPS 點位座標〉第二版（112 年 11 月，經濟部經能字第 11258024960 號函准予修正）"
# 彰化北側、南側廊道是另一份較早的公告：只有外圍 A～D 四點（TWD97 經緯度），沒有案場劃分
CH_CSV = os.path.join(RAW, "taipower_changhua_corridors_2017.csv")
CH_SRC = "台電公告〈彰化離岸風電海纜上岸共同廊道範圍〉（依經濟部 106 年 8 月 2 日經能字第 10602611030 號函）"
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
                # 同一條廊道跨兩個縣市時會出現兩次（竹南廊道：新竹、苗栗），合併成一筆
                cur = next((c for c in rows if c["name"] == row["共同廊道"]), None)
                if not cur:
                    cur = {"name": row["共同廊道"], "region": row["區域"], "points": [], "bridges_actual": "", "bridges_planned": ""}
                    rows.append(cur)
                cur["bridges_actual"] = cur["bridges_actual"] or row["彩虹橋可用量_實際"]
                cur["bridges_planned"] = cur["bridges_planned"] or row["彩虹橋可用量_台電規劃"]
            if cur and row["併網點"] and norm(row["併網點"]) not in cur["points"]:
                cur["points"].append(norm(row["併網點"]))
    for c in rows:
        for p in c["points"]:
            if p in pts and c["name"] not in pts[p]["corridors"]:
                pts[p]["corridors"].append(c["name"])
    return rows


def bridges(text, zone):
    """彩虹橋數量；竹南廊道分區寫成「1區：0\n2區：1\n3區：0」，有分區時只取該區。"""
    text = (text or "").strip()
    if zone:
        m = re.search(re.escape(zone) + r"\s*[：:]\s*(\d+)", text)
        if m:
            return m.group(1)
    return text.replace("\n", "；")


def read_corridor_gps(corridor_rows):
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
    info = {c["name"]: c for c in corridor_rows}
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
            c = info.get(name, {})
            props.update({"kind": "corridor", "lanes": 0, "grid_points": "、".join(c.get("points", [])),
                          "bridges_actual": bridges(c.get("bridges_actual"), zone),
                          "bridges_planned": bridges(c.get("bridges_planned"), zone)})
        elif part == "outer":
            c = info.get(name, {})
            props.update({
                "kind": "corridor", "lanes": lanes.get((name, zone), 0),
                "shore_m": round(km(pts["A"], pts["B"]) * 1000), "isobath_m": round(km(pts["C"], pts["D"]) * 1000),
                "length_km": round(km([(pts["A"][0] + pts["B"][0]) / 2, (pts["A"][1] + pts["B"][1]) / 2],
                                      [(pts["C"][0] + pts["D"][0]) / 2, (pts["C"][1] + pts["D"][1]) / 2]), 1),
                "grid_points": "、".join(c.get("points", [])),
                "bridges_actual": bridges(c.get("bridges_actual"), zone),
                "bridges_planned": bridges(c.get("bridges_planned"), zone),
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


def export_sea_end(fid, cables, end):
    """最長那條輸出海纜在海上的那一端（離併網點較遠的一端）與整條線（由海往岸）。"""
    exports = [c for c in cables if c["properties"].get("farm_id") == fid and c["properties"]["kind"] == "export"]
    if not exports:
        return None, None
    def length(c):
        g = c["geometry"]["coordinates"]
        return sum(km(g[i], g[i + 1]) for i in range(len(g) - 1))
    line = list(max(exports, key=length)["geometry"]["coordinates"])
    if km(line[0], end) < km(line[-1], end):
        line.reverse()
    return line[0], line


def oss_for(fid, farm, gp, cables, manual):
    """光點的起點：海上變電站。回傳 (座標, 依據代碼, 說明)。
    1. oss.json 有的（衛星影像偵測、業者附圖）；2. 輸出海纜在海上的端點（布告座標，海纜都從變電站出發）；
    3. 沒有海上變電站的風場（風機串直接上岸）用輸出海纜海上端的風機；4. 都沒有就用風場中心。"""
    end = [gp["lon"], gp["lat"]]
    if fid in manual:
        m = manual[fid]
        return [m["lon"], m["lat"]], m["basis"], m["note"]
    sea, _ = export_sea_end(fid, cables, end)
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
    "formosa1": "海洋示範沒有海上變電站，各組海纜串接風機後直接上岸；起點是最長那組海纜在海上的第一支風機",
    "haineng": "海能沒有海上變電站，四組內陣列海纜各從一支風機（A01～D01）直接接上岸（TJB）；起點是最長那組的風機",
    "zhongneng": "中能的輸出海纜在海上的端點都緊鄰風機（< 25 m），沒有海上變電站；起點是最長那條輸出海纜接的風機",
    # 以下沒有輸出海纜逐條座標：起點用海纜廊道（或海纜區域）離風場最近的一點，也就是海纜離開風場的地方
    "yunneng": "允能沒有海上變電站：66 kV 海纜直接送到台西、四湖兩座陸上變電站（Power Technology 等報導）；"
               "Sentinel-2 在風場外 1.5 km 內也沒有找到風機以外的結構物。起點是海纜廊道離風場最近的一點",
    "tpc1": "台電一期沒有海上變電站：風機由海纜引接後自永興海埔地上岸、轉陸纜接到大城變電所（環評資料）；"
            "Sentinel-2 也沒有找到變電站大小的結構物。起點是海纜區域離風場最近的一點",
    "changfang": "彰芳西島沒有海上變電站：66 kV 陣列海纜串接風機，7 條輸出海纜（合計約 210 km）直接上岸（offshoreWIND.biz 報導）；"
                 "Sentinel-2 在風場外 1.5 km 內也沒有找到風機以外的結構物。起點是海纜廊道離風場最近的一點",
    "xidao": "西島與彰芳同一套海纜系統，沒有海上變電站；起點是彰芳海纜廊道離西島最近的一點",
}
CORRIDOR_OF = {"xidao": "changfang"}  # 西島和彰芳共用施工布告切出的海纜廊道


def route_for(fid, farm, gp, cables, oss, oss_basis):
    """海上變電站 → 輸出海纜（或海纜廊道）→ 上岸點 → 併網點。回傳 (座標, 依據)。"""
    end = [gp["lon"], gp["lat"]]
    sea, line = export_sea_end(fid, cables, end)
    if line:
        return ([oss] if km(oss, line[0]) > 0.05 else []) + line + [end], "export_cable"
    cid = CORRIDOR_OF.get(fid, fid)
    corridors = [c for c in cables if c["properties"].get("farm_id") == cid and c["properties"]["kind"] in ("corridor", "cable_area")]
    if corridors:
        ring = max(corridors, key=lambda c: len(c["geometry"]["coordinates"][0]))["geometry"]["coordinates"][0]
        land = min(ring, key=lambda p: km(p, end))
        sea = min(ring, key=lambda p: km(p, oss))  # 從變電站（或風場中心）進入廊道最近的一點
        # 沒有海上變電站：光點從海纜離開風場的地方出發
        return ([] if oss_basis == "no_oss" else [oss]) + [sea, land, end], "cable_corridor"
    return [oss, end], "straight"


def main():
    pts, skipped = read_grid_points()
    corridors = read_corridors(pts)
    gps = read_corridor_gps(corridors)
    cfg = json.load(open(os.path.join(RAW, "farm_power.json"), encoding="utf-8"))
    farms = {f["properties"]["id"]: f for f in json.load(open(os.path.join(ROOT, "data", "windfarms.geojson"), encoding="utf-8"))["features"]}
    cables = json.load(open(os.path.join(ROOT, "data", "cables.geojson"), encoding="utf-8"))["features"]
    manual = json.load(open(OSS_JSON, encoding="utf-8"))["farms"] if os.path.exists(OSS_JSON) else {}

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
        oss, oss_basis, oss_note = oss_for(fid, farms[fid], gp, cables, manual)
        coords, route_basis = route_for(fid, farms[fid], gp, cables, oss, oss_basis)
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(oss[0], 6), round(oss[1], 6)]},
                      "properties": {"kind": "oss", "farm_id": fid, "farm": farms[fid]["properties"]["name"],
                                     "basis": oss_basis, "note": oss_note}})
        nearest = min(pts.values(), key=lambda q: km(coords[0], [q["lon"], q["lat"]]))
        feats.append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[round(x, 5), round(y, 5)] for x, y in coords]},
                      "properties": {"kind": "route", "farm_id": fid, "farm": farms[fid]["properties"]["name"], "grid": gp["id"],
                                     "grid_basis": c["grid_basis"], "route_basis": route_basis, "start_basis": oss_basis}})
        power["farms"][fid] = {k: c[k] for k in ("units", "taipower", "grid", "grid_basis", "grid_note", "online") if k in c}
        if c.get("taipower_share_with"):
            power["farms"][fid]["taipower_share_with"] = c["taipower_share_with"]
        print(f"{fid:10s} → {gp['id']:8s} {c['grid_basis']:8s} 路線 {route_basis:14s} 起點 {oss_basis:12s}（離風場最近的表列併網點：{nearest['id']}）")

    for g in gps:
        feats.append({"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [g["ring"]]}, "properties": g["props"]})
    meta = {"corridors": corridors, "skipped_points": skipped, "source": SRC_NAME}
    out = {"type": "FeatureCollection", "meta": meta, "features": feats}
    with open(os.path.join(ROOT, "data", "grid.geojson"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(ROOT, "data", "power.json"), "w", encoding="utf-8") as f:
        json.dump(power, f, ensure_ascii=False, indent=1)
    print(f"併網點 {len(pts)} 個（沒有座標 {len(skipped)} 列）、路線 {len(power['farms'])} 條、廊道多邊形 {len(gps)} 個")
    for g in gps:
        p = g["props"]
        if p["kind"] == "corridor":
            print(f"  {p['name']}{p['zone']}：{p['lanes']} 個案場、上岸端寬 {p.get('shore_m', '—')} m、20 m 等深線寬 {p.get('isobath_m', '—')} m、長 {p.get('length_km', '—')} km；"
                  f"併網點 {p['grid_points'] or '（Excel 沒列）'}；彩虹橋 實際 {p['bridges_actual'] or '—'}／規劃 {p['bridges_planned'] or '—'}")
    named = {g["props"]["name"] for g in gps}
    for c in corridors:
        if c["name"] not in named:
            print(f"  Excel 有、台電 GPS 沒有的廊道：{c['name']}（{'、'.join(c['points'])}）")
    for s in skipped:
        print("  沒有座標：", s)


if __name__ == "__main__":
    main()
