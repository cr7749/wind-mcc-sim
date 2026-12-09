#!/usr/bin/env python3
"""
檢查 data/*.geojson：多邊形是否有效（自相交、點序）、經緯度是否顛倒或超出台灣西部海域、
風機是否落在所屬風場內、風場之間是否重疊、海纜線是否有效；並畫出 data/preview.png。

用法：pip install shapely matplotlib && python3 tools/validate_geojson.py
"""
import json
import os
import sys

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from shapely.geometry import shape, Point
from shapely.validation import explain_validity

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = os.path.join(ROOT, "data")
LAT = (22.5, 25.5)
LON = (119.5, 121.0)


def load(name):
    return json.load(open(os.path.join(D, f"{name}.geojson"), encoding="utf-8"))["features"]


def main():
    farms, turbines, lanes, cables = load("windfarms"), load("turbines"), load("lanes"), load("cables")
    problems = []

    def check_coords(kind, name, coords):
        for lon, lat in coords:
            if not (LAT[0] <= lat <= LAT[1] and LON[0] <= lon <= LON[1]):
                problems.append(f"{kind} {name}: 點 ({lat:.4f}, {lon:.4f}) 超出台灣西部海域，可能經緯度顛倒")

    print("== 風場 ==")
    geoms = {}
    for f in farms:
        p = f["properties"]
        g = shape(f["geometry"])
        geoms[p["name"]] = g
        check_coords("風場", p["name"], f["geometry"]["coordinates"][0])
        ok = g.is_valid
        if not ok:
            problems.append(f"風場 {p['name']}: 多邊形無效 – {explain_validity(g)}")
        km2 = g.area * (111.32 ** 2) * 0.913  # 約略面積（緯度 24° 的經度縮放）
        print(f"  {'OK ' if ok else 'BAD'} {p['name']:<20} {len(f['geometry']['coordinates'][0]) - 1:>3} 點  "
              f"約 {km2:7.1f} km²  {p['status']}  {p['boundary_kind']}")

    print("== 風機是否落在所屬風場內 ==")
    farm_of = {}
    by_farm = {}
    for f in turbines:
        p = f["properties"]
        lon, lat = f["geometry"]["coordinates"]
        check_coords("風機", p["id"], [(lon, lat)])
        by_farm.setdefault(p["farm"], []).append(Point(lon, lat))
    for farm, pts in by_farm.items():
        g = geoms[farm_of.get(farm, farm)]
        outside = [pt for pt in pts if not g.buffer(0.0005).contains(pt)]  # 約 50 公尺容差
        msg = f"  {farm:<22} {len(pts):>3} 支，範圍外 {len(outside)} 支"
        print(msg)
        if outside:
            problems.append(msg.strip())

    print("== 風場重疊 ==")
    names = list(geoms)
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            inter = geoms[a].intersection(geoms[b]).area
            if inter > 0:
                share = inter / min(geoms[a].area, geoms[b].area)
                print(f"  {a} ∩ {b}: 占較小者 {share:.1%}")

    print("== 航道 ==")
    for f in lanes:
        g = shape(f["geometry"])
        coords = f["geometry"]["coordinates"][0] if f["geometry"]["type"] == "Polygon" else f["geometry"]["coordinates"]
        check_coords("航道", f["properties"]["name"], coords)
        if not g.is_valid:
            problems.append(f"航道 {f['properties']['name']}: 無效 – {explain_validity(g)}")
    print(f"  {len(lanes)} 筆")

    print("== 海纜 ==")
    from collections import Counter
    kinds = Counter()
    for f in cables:
        p = f["properties"]
        g = shape(f["geometry"])
        coords = f["geometry"]["coordinates"][0] if f["geometry"]["type"] == "Polygon" else f["geometry"]["coordinates"]
        check_coords("海纜", p["id"], coords)
        if not g.is_valid:
            problems.append(f"海纜 {p['id']}: 無效 – {explain_validity(g)}")
        kinds[p["kind"]] += 1
        if p["kind"] == "array" and p["farm_id"] in {x["properties"]["id"] for x in farms}:
            fg = next(shape(x["geometry"]) for x in farms if x["properties"]["id"] == p["farm_id"])
            if not fg.buffer(0.01).contains(g):  # 約 1 公里容差：陣列海纜應在風場附近
                print(f"  注意：{p['id']} 有部分在風場 {p['farm']} 外 1 km 以上")
    print("  " + "、".join(f"{k} {v} 筆" for k, v in kinds.items()))

    plot(farms, turbines, lanes, cables)

    print("\n== 結果 ==")
    if problems:
        for p in problems:
            print("  ✗", p)
        sys.exit(1)
    print("  全部通過")


def plot(farms, turbines, lanes, cables):
    for path in ("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",):
        if os.path.exists(path):
            font_manager.fontManager.addfont(path)
            plt.rcParams["font.family"] = font_manager.FontProperties(fname=path).get_name()
    colors = {"運轉中": "#2a9d8f", "施工中": "#e9c46a", "開發中": "#b5a7f2", "規劃中": "#8d99ae", "暫停開發": "#5c5c5c"}
    fig, ax = plt.subplots(figsize=(11, 12), dpi=110)
    for f in lanes:
        g = f["geometry"]
        if g["type"] == "Polygon":
            xs, ys = zip(*g["coordinates"][0])
            ax.fill(xs, ys, color="#457b9d" if f["properties"]["kind"] == "lane" else "#a8dadc",
                    alpha=0.25, lw=0.6, ec="#457b9d")
        else:
            xs, ys = zip(*g["coordinates"])
            ax.plot(xs, ys, "--", color="#1d3557", lw=0.8)
    for f in cables:
        g, k = f["geometry"], f["properties"]["kind"]
        if g["type"] == "Polygon":
            xs, ys = zip(*g["coordinates"][0])
            ax.fill(xs, ys, color="#c77dff", alpha=0.12, lw=0)
            ax.plot(xs, ys, ":", color="#7b2cbf", lw=0.6)
        else:
            xs, ys = zip(*g["coordinates"])
            ax.plot(xs, ys, "-", color="#7b2cbf" if k == "export" else "#c77dff", lw=0.9 if k == "export" else 0.5)
    for f in farms:
        p = f["properties"]
        xs, ys = zip(*f["geometry"]["coordinates"][0])
        ls = {"permitted_site": "-", "farm_boundary": "-", "eia_boundary": "-", "construction_area": "--",
              "construction_area_trimmed": "--", "planned_area": "-."}.get(p["boundary_kind"], ":")
        ax.fill(xs, ys, color=colors[p["status"]], alpha=0.25)
        ax.plot(xs, ys, ls, color=colors[p["status"]], lw=1.4)
        c = shape(f["geometry"]).representative_point()
        ax.annotate(p["name"], (c.x, c.y), fontsize=8, ha="center")
    tx = [f["geometry"]["coordinates"][0] for f in turbines]
    ty = [f["geometry"]["coordinates"][1] for f in turbines]
    ax.scatter(tx, ty, s=3, color="#264653", zorder=3)
    ax.plot([119.9, 120.6, 120.6, 119.9, 119.9], [24.0, 24.0, 24.5, 24.5, 24.0], color="#e76f51", lw=1)
    ax.annotate("台中外海監測範圍", (120.25, 24.51), color="#e76f51", fontsize=8, ha="center")
    ax.set_xlim(119.6, 120.95)
    ax.set_ylim(23.45, 24.85)
    ax.set_aspect(1 / 0.913)
    ax.grid(alpha=0.3)
    ax.set_title("風場範圍檢查圖（實線＝官方／環說書範圍、虛線＝施工範圍、點線＝風機凸包；綠＝運轉中、黃＝施工中、灰＝規劃中；"
                 "紫＝海纜，深＝輸出、淺＝陣列、點線面＝廊道）", fontsize=8)
    fig.tight_layout()
    fig.savefig(os.path.join(D, "preview.png"))
    print("  已畫出 data/preview.png")


if __name__ == "__main__":
    main()
