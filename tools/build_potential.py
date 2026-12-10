#!/usr/bin/env python3
"""離岸風電潛力場址 → data/potential.geojson。

輸入 data/raw/potential/potential_sites_11406.csv（經濟部能源署〈台灣離岸風電潛力場址地理資訊〉，政府資料開放平台
https://data.gov.tw/dataset/36681，使用者下載的 _11406 版，
Tab 分隔、TWD97 二度分帶 TM2 座標，36 處）。

點位依檔案順序連成多邊形，算出面積和檔案的「面積總計」比對。三處照順序連會自我交錯，
拆成兩個環後面積和公告一致（差 0.1% 內），寫死在 SPLIT：
- 新竹縣（3）：3-1～3-6 是外框，3-7～3-10 是中間挖掉的洞（28.2 − 6.0 ＝ 22.2 km²）
- 台中市1（7）：7-1～7-4、7-5～7-10 兩塊（12.2 ＋ 24.6 ＝ 36.8 km²）
- 屏東縣（36）：36-1～36-4、36-5～36-8 兩塊（17.6 ＋ 14.9 ＝ 32.5 km²）

另外算每處和 data/windfarms.geojson 現有風場的重疊（重疊 ≥ 1 km² 或占風場 ≥ 10% 才列）。

用法：python3 tools/build_potential.py（需要 pyproj、shapely）
"""
import csv, json, os
from pyproj import Transformer
from shapely.geometry import Polygon, MultiPolygon, shape, mapping
from shapely.ops import transform

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "data", "raw", "potential", "potential_sites_11406.csv")
OUT = os.path.join(ROOT, "data", "potential.geojson")
SOURCE = "經濟部能源署〈台灣離岸風電潛力場址地理資訊〉（政府資料開放平台 data.gov.tw/dataset/36681，114 年 6 月下載版），政府資料開放授權條款第 1 版"
# 場址編號 → (方式, 第二個環從第幾點開始)
SPLIT = {3: ("hole", 6), 7: ("parts", 4), 36: ("parts", 4)}
SPLIT_NOTE = {
    "hole": "點位照順序連會自我交錯；拆成外框與中間挖掉的範圍後，面積和公告一致",
    "parts": "點位照順序連會自我交錯；拆成兩塊後，面積和公告一致",
}

to_ll = Transformer.from_crs("EPSG:3826", "EPSG:4326", always_xy=True).transform
to_tm = Transformer.from_crs("EPSG:4326", "EPSG:3826", always_xy=True).transform


def r6(geom):
    return json.loads(json.dumps(mapping(geom)), parse_float=lambda x: round(float(x), 6))


def main():
    sites = {}
    with open(SRC, encoding="utf-8-sig") as f:
        for row in csv.DictReader(f, delimiter="\t"):
            if not row.get("場址編號(項次)"):
                continue
            no = int(row["場址編號(項次)"])
            s = sites.setdefault(no, {"no": no, "city": row["City"].strip(), "name": row["Name"].strip(),
                                      "area_km2": float(row["面積總計(Km2)(統計數值)"]), "pts": []})
            s["pts"].append((float(row["TWD 97二度分帶座標(X)"]), float(row["TWD 97二度分帶座標(Y)"])))

    farms = [(f["properties"]["name"], transform(to_tm, shape(f["geometry"])))
             for f in json.load(open(os.path.join(ROOT, "data", "windfarms.geojson"), encoding="utf-8"))["features"]]

    feats = []
    for no, s in sorted(sites.items()):
        pts, note = s["pts"], ""
        if no in SPLIT:
            how, i = SPLIT[no]
            a, b = pts[:i], pts[i:]
            geom = Polygon(a, [b]) if how == "hole" else MultiPolygon([Polygon(a), Polygon(b)])
            note = SPLIT_NOTE[how]
        else:
            geom = Polygon(pts)
        assert geom.is_valid, (no, s["name"])
        calc = geom.area / 1e6
        diff = calc / s["area_km2"] - 1
        if abs(diff) > 0.005:
            note = (note + "；" if note else "") + f"依點位算出 {calc:.1f} km²，和公告面積差 {diff * 100:+.1f}%"
        overlap = []
        for name, fg in farms:
            o = geom.intersection(fg).area / 1e6
            if o >= 1 or (fg.area and o / (fg.area / 1e6) >= 0.1):
                overlap.append(f"{name}（{o:.0f} km²）" if o >= 1 else name)
        print(f"{no:>2} {s['name']:8} 公告 {s['area_km2']:6.1f} 算出 {calc:6.1f} km²  {'、'.join(overlap)}")
        feats.append({"type": "Feature", "properties": {
            "kind": "potential_site", "no": no, "city": s["city"], "name": s["name"], "area_km2": s["area_km2"],
            "area_calc_km2": round(calc, 1), "points": len(pts), "farms": "、".join(overlap), "note": note, "source": SOURCE,
        }, "geometry": r6(transform(to_ll, geom))})

    with open(OUT, "w", encoding="utf-8") as f:
        json.dump({"type": "FeatureCollection", "features": feats}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"潛力場址 {len(feats)} 處 → {os.path.relpath(OUT, ROOT)}（{os.path.getsize(OUT) // 1024} KB）")


if __name__ == "__main__":
    main()
