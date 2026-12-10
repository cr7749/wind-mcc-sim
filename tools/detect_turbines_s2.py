"""從 Sentinel-2 衛星影像找風機位置（給沒有公開逐支座標的風場用，例如彰芳、西島）。

這不是官方座標，是影像判讀的結果，輸出會標明「衛星影像偵測」。做法：

1. 用 Earth Search 找近一年拍到這座風場的 Sentinel-2 L2A，挑海面乾淨（沒雲、沒霧、反光少）的幾次過境。
2. 每張圖找「比周圍海面亮很多、而且是附近最亮」的小亮點（風機塔架與機艙在 10 m 解析度約 1～3 個像素）。
3. 多個日期都出現在同一位置（50 m 內）才算風機；船會移動，只出現一次的不算。
4. 位置取各日期的中位數；只留在風場範圍（外擴 300 m）內、而且離其他風場已知風機 300 m 以上的點。
5. 同一套參數先拿有官方座標的風場驗證（--validate），看找到幾成、位置差多少、多抓了幾個。

用法：
  python tools/detect_turbines_s2.py --validate gc_se zhongneng      # 驗證
  python tools/detect_turbines_s2.py changfang xidao                # 偵測，寫到 data/raw/satellite/s2_turbines.json

需要 rasterio、numpy、scipy、shapely（只在本機執行一次，結果存進 repo；網站部署不需要）。
"""
import argparse
import datetime as dt
import json
import math
import os
import sys

import numpy as np
from scipy import ndimage as ndi
from shapely.geometry import Point, shape

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_sat as B  # noqa: E402  共用：風場裁切範圍、STAC 搜尋、過境分組、拼接與陸地遮罩

ROOT = B.ROOT
OUT = os.path.join(ROOT, "data", "raw", "satellite", "s2_turbines.json")

DAYS = 365          # 往回找多久
MAX_SCENE_CLOUD = 40  # 圖幅雲量（%）超過就不看
DATES = 8           # 最多用幾次過境
CLOUD_MAX = 0.01    # 海面比當天中位數亮 25 以上的比例（同 build_sat 的雲量算法）
HAZE_MAX = 80       # 海面中位數超過就算有霧或反光
Z_MIN = 6.0         # 亮點要比周圍海面亮幾個標準差
NMS_PX = 21         # 210 m 內只留最亮的一點（風機間距都在 500 m 以上）
MATCH_M = 50        # 不同日期在幾公尺內算同一點
MIN_HITS = 0.5      # 至少要在幾成的日期出現
FARM_BUF_M = 300
OTHER_M = 300


def farm_geoms():
    fs = json.load(open(os.path.join(ROOT, "data", "windfarms.geojson"), encoding="utf-8"))["features"]
    return {f["properties"]["id"]: (f["properties"], shape(f["geometry"])) for f in fs}


def merc_xy(lon, lat):
    xs, ys = B.wtrans("EPSG:4326", B.MERC, [lon], [lat])
    return xs[0], ys[0]


def lonlat(xs, ys):
    return B.wtrans(B.MERC, "EPSG:4326", list(xs), list(ys))


def good_passes(farm):
    items = B.search(farm["bbox"], DAYS)
    items = [it for it in items if (it["properties"].get("eo:cloud_cover") or 0) <= MAX_SCENE_CLOUD]
    ps = sorted(B.passes(items).values(), key=lambda p: p["key"], reverse=True)
    B.log(f"{farm['id']}: {len(ps)} 次過境（圖幅雲量 ≤ {MAX_SCENE_CLOUD}%）")
    out = []
    for p in ps:
        try:
            dst, land, T, used = B.mosaic(farm, list(p["tiles"].values()))
        except Exception as e:  # 單張讀不到就跳過
            B.log("  略過", p["key"], e)
            continue
        valid = dst.sum(0) > 0
        sea = valid & ~land
        if valid.mean() < 1 - B.MAX_NODATA or sea.sum() < 1000:
            continue
        gray = dst.astype(np.float32).mean(0)
        med = float(np.median(gray[sea]))
        cloud = float((gray[sea] > med + B.CLOUD_ABOVE).mean())
        ok = cloud <= CLOUD_MAX and med <= HAZE_MAX
        B.log(f"  {p['key']} 雲 {cloud:.4f} 海面 {med:.0f} {'✓' if ok else ''}")
        if ok:
            out.append({"key": p["key"], "datetime": p["datetime"], "scenes": used, "gray": gray, "sea": sea, "T": T})
        if len(out) >= DATES:
            break
    return out


def detect(img):
    g, sea = img["gray"], img["sea"]
    m = ndi.uniform_filter(g, 31)
    s = np.sqrt(np.maximum(ndi.uniform_filter(g * g, 31) - m * m, 0))
    z = (g - m) / (s + 1)
    z[~ndi.binary_erosion(sea, iterations=8)] = 0  # 離陸地、圖邊太近的不要
    peak = (z == ndi.maximum_filter(z, NMS_PX)) & (z > Z_MIN)
    rows, cols = np.nonzero(peak)
    # 亮塊面積（z > 3 且和亮點相連的像素數）：風機約 1～4 個像素，海上變電站平台比較大
    lab, _ = ndi.label(z > 3)
    sizes = np.bincount(lab.ravel())
    pts = []
    for r, c in zip(rows, cols):
        r0, r1, c0, c1 = max(r - 1, 0), r + 2, max(c - 1, 0), c + 2
        w = np.maximum(g[r0:r1, c0:c1] - m[r, c], 0)
        rr, cc = np.mgrid[r0:r1, c0:c1]
        cy, cx = (float((w * rr).sum() / w.sum()), float((w * cc).sum() / w.sum())) if w.sum() > 0 else (r, c)
        x, y = img["T"] * (cx + 0.5, cy + 0.5)
        pts.append((x, y, float(z[r, c]), int(sizes[lab[r, c]])))
    return pts


def consensus(per_date):
    n = len(per_date)
    clusters = []  # [sum_x, sum_y, xs, ys, zs, dates]
    for k, pts in enumerate(per_date):
        for x, y, z, area in pts:
            best, bd = None, MATCH_M
            for cl in clusters:
                cx, cy = np.median(cl[2]), np.median(cl[3])
                d = math.hypot(x - cx, y - cy)
                if d < bd and k not in cl[5]:
                    best, bd = cl, d
            if best is None:
                clusters.append([[area], 0, [x], [y], [z], {k}])
            else:
                best[0].append(area); best[2].append(x); best[3].append(y); best[4].append(z); best[5].add(k)
    need = max(2, math.ceil(MIN_HITS * n))
    keep = [cl for cl in clusters if len(cl[5]) >= need]
    out = []
    for cl in keep:
        x, y = float(np.median(cl[2])), float(np.median(cl[3]))
        spread = float(np.median([math.hypot(a - x, b - y) for a, b in zip(cl[2], cl[3])]))
        out.append({"x": x, "y": y, "hits": len(cl[5]), "of": n, "z": round(float(np.median(cl[4])), 1), "spread_m": round(spread, 1),
                    "area_px": float(np.median(cl[0]))})
    return out


def run(fid, farms, geoms, known):
    farm = next(f for f in farms if f["id"] == fid)
    imgs = good_passes(farm)
    if len(imgs) < 2:
        raise SystemExit(f"{fid}：乾淨的影像不到 2 張，無法比對")
    per = [detect(i) for i in imgs]
    pts = consensus(per)
    # 範圍與其他風場
    poly_m = B_poly_merc(geoms[fid][1]).buffer(FARM_BUF_M)
    others = [merc_xy(*c) for f2, cs in known.items() if f2 != farm["name"] for c in cs]
    res = []
    for p in pts:
        if not poly_m.contains(Point(p["x"], p["y"])):
            continue
        if any(math.hypot(p["x"] - ox, p["y"] - oy) < OTHER_M for ox, oy in others):
            continue
        res.append(p)
    lons, lats = lonlat([p["x"] for p in res], [p["y"] for p in res])
    for p, lo, la in zip(res, lons, lats):
        p["lon"], p["lat"] = round(lo, 6), round(la, 6)
    dates = [{"key": i["key"], "datetime": i["datetime"], "scenes": i["scenes"]} for i in imgs]
    B.log(f"{fid}：{len(imgs)} 張影像，每張找到 {[len(x) for x in per]} 個亮點，合併後範圍內 {len(res)} 點")
    return res, dates


def B_poly_merc(geom):
    import shapely
    return shapely.transform(geom, lambda c: np.column_stack(B.wtrans("EPSG:4326", B.MERC, list(c[:, 0]), list(c[:, 1]))))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("farms", nargs="+")
    ap.add_argument("--validate", action="store_true", help="和官方座標比對，不寫檔")
    a = ap.parse_args()
    # build_sat 只裁運轉中、施工中的風場；偵測時連規劃中、暫停開發的也要能查（確認場址上是否已有結構物）
    B.STATUSES = ("運轉中", "施工中", "開發中", "規劃中", "暫停開發")
    farms = B.load_farms()
    geoms = farm_geoms()
    tbs = json.load(open(os.path.join(ROOT, "data", "turbines.geojson"), encoding="utf-8"))["features"]
    known = {}
    for t in tbs:
        known.setdefault(t["properties"]["farm"], []).append(t["geometry"]["coordinates"])
    out = {"generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
           "method": __doc__.strip().split("\n\n")[1], "params": dict(
               days=DAYS, max_scene_cloud=MAX_SCENE_CLOUD, dates=DATES, z_min=Z_MIN, nms_m=NMS_PX * B.RES,
               match_m=MATCH_M, min_hits=MIN_HITS, farm_buffer_m=FARM_BUF_M, other_farm_m=OTHER_M),
           "attribution": "Contains modified Copernicus Sentinel data", "farms": {}}
    for fid in a.farms:
        res, dates = run(fid, farms, geoms, known)
        name = geoms[fid][0]["name"]
        if a.validate:
            offi = [merc_xy(*c) for c in known.get(name, [])]
            dist = [min(math.hypot(p["x"] - ox, p["y"] - oy) for p in res) if res else 1e9 for ox, oy in offi]
            found = [d for d in dist if d <= 60]
            extra = [p for p in res if min(math.hypot(p["x"] - ox, p["y"] - oy) for ox, oy in offi) > 150]
            areas = [p["area_px"] for p in res if p not in extra]
            B.log(f"  風機亮塊面積：中位數 {np.median(areas) if areas else 0:.1f} px、最大 {max(areas) if areas else 0:.1f} px；多抓點面積 {[p['area_px'] for p in extra]}")
            B.log(f"驗證 {name}：官方 {len(offi)} 支，找到 {len(found)} 支（{len(found) / max(len(offi), 1):.0%}），"
                  f"位置差中位數 {np.median(found) if found else float('nan'):.1f} m、最大 {max(found) if found else float('nan'):.1f} m；"
                  f"多抓 {len(extra)} 點 {[(p['lon'], p['lat'], p['hits'], p['z']) for p in extra]}")
            continue
        out["farms"][fid] = {"name": name, "dates": dates, "points": [
            {k: p[k] for k in ("lon", "lat", "hits", "of", "z", "spread_m", "area_px")} for p in sorted(res, key=lambda p: (-p["lat"], p["lon"]))]}
    if not a.validate:
        os.makedirs(os.path.dirname(OUT), exist_ok=True)
        old = json.load(open(OUT, encoding="utf-8")) if os.path.exists(OUT) else {"farms": {}}
        old["farms"].update(out["farms"])
        out["farms"] = old["farms"]
        json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        B.log("寫入", OUT)


if __name__ == "__main__":
    main()
