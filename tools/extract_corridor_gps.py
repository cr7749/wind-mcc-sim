#!/usr/bin/env python3
"""把台電〈離岸風力區塊開發共同廊道 GPS 點位座標〉PDF 的點位表轉成 CSV。

用法：python3 tools/extract_corridor_gps.py 離岸風力區塊開發共同廊道gps點位座標.pdf
輸出：data/raw/grid/taipower_corridor_gps_2023-11.csv

需要 pdftotext（poppler-utils）。每個點位有 TWD97 二度分帶（TM2）與 TWD97 經緯度，兩組都存；
需要 pyproj：把 TM2 換算成經緯度（lon_use、lat_use，網站用這組），和表上的經緯度比對，差超過 5 m 的寫在 note。
TWD97 經緯度與 WGS84 差距在 1 m 內，網站直接當 WGS84 用。
"""
import csv
import math
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "raw", "grid", "taipower_corridor_gps_2023-11.csv")
TABLE = re.compile(r"表\s*2\.\d+\.\d+\s*(\S+?廊道)(?:\((\d)\s*區\))?\s*GPS\s*點位")
ROW = re.compile(r"(?<![A-Za-z0-9])([123]?[A-E]|[a-d][1-9])\s+(\d{6}\.\d+)\s+(\d{7}\.\d+)\s+(\d{2}\.\d+)\s+(\d{3}\.\d+)")


def part_of(label):
    if label[0] in "123" and len(label) == 2:
        return "boundary", label[1]
    if label[0] in "abcd":
        return f"lane{label[1]}", label[0]
    return "outer", label


def main(pdf):
    text = subprocess.run(["pdftotext", "-layout", pdf, "-"], capture_output=True, text=True, check=True).stdout
    rows, corridor, zone = [], None, ""
    for line in text.splitlines():
        m = TABLE.search(line)
        if m:
            corridor, zone = m.group(1), (m.group(2) + "區" if m.group(2) else "")
            continue
        for m in ROW.finditer(line):
            if not corridor:
                continue
            label, x, y, lat, lon = m.group(1), float(m.group(2)), float(m.group(3)), float(m.group(4)), float(m.group(5))
            part, corner = part_of(label)
            rows.append({"corridor": corridor, "zone": zone, "part": part, "point": label, "corner": corner,
                         "tm2_x": x, "tm2_y": y, "lat": lat, "lon": lon})
    # 網站用 TM2 換算的經緯度：2023-11 第二版的後龍廊道 c2，表上經緯度與 TM2 差約 59 m，
    # 而 TM2 正好落在 c1、c3 中間（其他點都是等距排列），所以以 TM2 為準，差異寫在 note。
    from pyproj import Transformer
    tf = Transformer.from_crs("EPSG:3826", "EPSG:4326", always_xy=True)
    worst = 0
    for r in rows:
        lon, lat = tf.transform(r["tm2_x"], r["tm2_y"])
        d = math.hypot((lon - r["lon"]) * 101000, (lat - r["lat"]) * 110600)
        r["lon_use"], r["lat_use"] = round(lon, 7), round(lat, 7)
        r["note"] = f"表上經緯度與 TM2 換算差 {d:.0f} m，採 TM2" if d > 5 else ""
        if d > 5:
            print(f"注意：{r['corridor']}{r['zone']} {r['point']} 表上經緯度與 TM2 換算差 {d:.1f} m，採 TM2")
        else:
            worst = max(worst, d)
    print(f"其餘點 TM2 換算與表上經緯度最大差 {worst:.2f} m")
    with open(OUT, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    by = {}
    for r in rows:
        by.setdefault(f"{r['corridor']}{r['zone']}", []).append(r["point"])
    for k, v in by.items():
        print(f"{k}：{len(v)} 點（{' '.join(v)}）")
    print(f"寫入 {OUT}，共 {len(rows)} 點")


if __name__ == "__main__":
    main(sys.argv[1])
