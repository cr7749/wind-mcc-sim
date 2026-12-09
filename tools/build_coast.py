#!/usr/bin/env python3
"""台灣本島海岸線（算離岸距離用）

輸入：OpenStreetMap natural=coastline 的 Overpass JSON（`out geom`），預設
      data/raw/osm/coastline_overpass.json（原始檔太大，不進版控，見 .gitignore）。
      取得方式見 docs/使用說明.md「離岸距離」。
輸出：data/coastline.geojson（台灣本島外圍一圈，TWD97 下簡化 20 m）

只取本島：把所有海岸線接起來圍成多邊形後取面積最大的一塊，所以澎湖等離島不算。
OSM 資料 © OpenStreetMap contributors，ODbL 授權；衍生的 coastline.geojson 同樣採 ODbL。
"""
import json
import os
import sys

import numpy as np
import shapely
from pyproj import Transformer
from shapely.geometry import LineString
from shapely.ops import linemerge, polygonize, unary_union

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw", "osm", "coastline_overpass.json")
OUT = os.path.join(ROOT, "data", "coastline.geojson")
SIMPLIFY_M = 20

_to97 = Transformer.from_crs(4326, 3826, always_xy=True)
_to84 = Transformer.from_crs(3826, 4326, always_xy=True)


def to97(g):
    return shapely.transform(g, lambda a: np.column_stack(_to97.transform(a[:, 0], a[:, 1])))


def to84(g):
    return shapely.transform(g, lambda a: np.column_stack(_to84.transform(a[:, 0], a[:, 1])))


def read_lines(path):
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    lines = []
    if "elements" in d:  # Overpass JSON
        for e in d["elements"]:
            if e.get("type") == "way" and e.get("geometry"):
                lines.append(LineString([(p["lon"], p["lat"]) for p in e["geometry"]]))
        stamp = d.get("osm3s", {}).get("timestamp_osm_base")
    else:  # GeoJSON（例如 overpass turbo 匯出）
        for ft in d["features"]:
            g = ft["geometry"]
            if g["type"] == "LineString":
                lines.append(LineString(g["coordinates"]))
            elif g["type"] == "Polygon":
                lines.append(LineString(g["coordinates"][0]))
        stamp = None
    return lines, stamp


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else RAW
    out = sys.argv[2] if len(sys.argv) > 2 else OUT
    lines, stamp = read_lines(path)
    merged = linemerge(unary_union(lines))
    polys = list(polygonize(merged))
    if not polys:
        sys.exit("海岸線沒有圍成封閉多邊形：請確認下載範圍有包含整個台灣本島")
    island = max(polys, key=lambda p: to97(p).area)
    ring97 = LineString(to97(island).exterior.coords).simplify(SIMPLIFY_M)
    ring = to84(ring97)
    coords = [[round(x, 6), round(y, 6)] for x, y in ring.coords]
    fc = {
        "type": "FeatureCollection",
        "name": "coastline",
        "features": [{
            "type": "Feature",
            "properties": {
                "name": "台灣本島海岸線",
                "source": "OpenStreetMap natural=coastline（經 Overpass API）",
                "license": "ODbL 1.0，© OpenStreetMap contributors",
                "osm_timestamp": stamp,
                "note": f"本島外圍，TWD97 下簡化 {SIMPLIFY_M} m；不含澎湖等離島；僅供估算，非官方海岸線",
            },
            "geometry": {"type": "LineString", "coordinates": coords},
        }],
    }
    with open(out, "w", encoding="utf-8") as f:
        json.dump(fc, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{os.path.relpath(out, ROOT)}: {len(coords)} 點，周長 {ring97.length / 1000:.0f} km（{len(lines)} 條 OSM 海岸線）")


if __name__ == "__main__":
    main()
