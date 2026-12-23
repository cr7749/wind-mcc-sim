#!/usr/bin/env python3
"""大彰化東南（CHW01）陣列海纜示意線：從沃旭維護作業通報的附圖判讀。

不是官方座標。官方只公告風場角點與輸出海纜廊道，沒有陣列海纜逐條座標；
漁業署航船布告轉發的沃旭〈維護作業計畫〉（id 894，內政部台內地字第 1140022450 號函附件）
第 2 頁「維護作業範圍略圖」畫了每條陣列海纜連到哪幾支風機。做法：

1. 連接關係（哪支風機接哪支、哪幾支有拉回海上變電站）是人工看圖判讀，寫在下面的 STRINGS、FEEDERS。
   12 串、75 支，和官方風機數一致。
2. 用圖上 75 個綠色風機記號和航船布告的官方風機座標做仿射校正（誤差中位數約 8 m、最大約 19 m）。
3. 拉回變電站的長海纜與跨排的連線：在圖上沿藍線找最短路徑描出來，再用校正參數換成經緯度。
   同一排相鄰風機之間圖上畫成波浪符號，這裡用直線。
4. 海上變電站（CHW01-Z01）位置用 Sentinel-2 偵測到的亮點（驗證大彰化東南時多抓到的那一點）；
   附圖校正推得的位置和它相差約 40 m。

用法：python3 tools/trace_gc_se_arrays.py 維護作業計畫.pdf
輸出：data/raw/operator/gc_se_array_schematic.json（附件的船員名冊等個資不讀、不存）
"""
import heapq
import json
import math
import os
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from shapely.geometry import LineString

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "raw", "operator", "gc_se_array_schematic.json")
OSS = (120.003049, 24.156155)  # CHW01-Z01，航港局 113 年第 596 號航船布告附件（Sentinel-2 偵測點相差約 13 m）

# 判讀結果：每串依序列出風機；第一支是拉回變電站的那支（FEEDERS），分岔處另列在 BRANCHES
STRINGS = [
    ["A23", "A24", "A25"], ["A15", "A16", "A17", "A18", "A19", "A20", "A21", "A22"],
    ["A08", "A09", "A10", "A11", "A12", "A13", "A14"], ["A06", "A07"], ["A06", "A05", "A04", "A03", "A02", "A01"],
    ["B19", "B20"], ["C20", "C21", "C22", "C23", "C24", "C25"], ["B21", "B22", "B23", "B24", "B25"],
    ["B11", "B12", "B13", "B14", "B15", "B16", "B17", "B18"], ["B05", "B06", "B07", "B08", "B09", "B10"],
    ["B03", "B04"], ["B02", "B01"],
    ["C12", "C13", "C14", "C15", "C16", "C17", "C18", "C19"], ["C06", "C07", "C08", "C09", "C10", "C11"],
    ["C01", "C02", "C03", "C04", "C05"],
]
FEEDERS = ["A23", "A15", "A08", "A06", "B19", "B11", "B05", "B03", "B02", "C12", "C06", "C01"]
TRACED_LINKS = [("A23", "B21"), ("B20", "C20")]  # 跨排的連線，圖上是彎的，用描圖


def load_map(pdf):
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(["pdfimages", "-f", "2", "-l", "2", "-j", pdf, os.path.join(d, "p")], check=True)
        f = sorted(os.listdir(d))[0]
        return np.asarray(Image.open(os.path.join(d, f)).convert("RGB")).astype(int)


def main(pdf):
    im = load_map(pdf)
    r, g, b = im[..., 0], im[..., 1], im[..., 2]
    # 風機記號（綠）
    green = (g > 150) & (r < 120) & (b < 120)
    lab, n = ndi.label(green)
    cs, sz = ndi.center_of_mass(green, lab, range(1, n + 1)), ndi.sum(green, lab, range(1, n + 1))
    pts = [(c[1], c[0]) for c, s in zip(cs, sz) if s >= 6]
    rows = {"A": [p for p in pts if p[1] < 300], "B": [p for p in pts if 400 < p[1] < 450],
            "C": [p for p in pts if 500 < p[1] < 560]}
    tb = {f["properties"]["id"]: f["geometry"]["coordinates"]
          for f in json.load(open(os.path.join(ROOT, "data", "turbines.geojson"), encoding="utf-8"))["features"]
          if f["properties"]["farm"] == "大彰化東南"}
    pix, P, L = {}, [], []
    for k, v in rows.items():
        v = sorted(v, key=lambda p: -p[0])  # 東→西＝01→25
        if len(v) != 25:
            sys.exit(f"{k} 排找到 {len(v)} 個風機記號，應為 25")
        for i, p in enumerate(v, 1):
            tid = f"{k}{i:02d}"
            pix[tid] = p
            P.append([p[0], p[1], 1])
            L.append(tb[tid])
    P, L = np.array(P), np.array(L)
    A = np.linalg.lstsq(P, L, rcond=None)[0]
    kx, ky = 111320 * math.cos(math.radians(24.15)), 110570
    err = [math.hypot((a[0] - c[0]) * kx, (a[1] - c[1]) * ky) for a, c in zip(P @ A, L)]
    to_ll = lambda x, y: [round(v, 7) for v in (np.array([x, y, 1]) @ A)]
    # 變電站記號（洋紅三角形）
    mag = (r > 170) & (g < 80) & (b > 150)
    lab2, n2 = ndi.label(mag)
    oss_px = min((tuple(c[::-1]) for c in ndi.center_of_mass(mag, lab2, range(1, n2 + 1))),
                 key=lambda c: math.hypot(c[0] - pix["B03"][0], c[1] - pix["B03"][1] + 30))
    oss_map = to_ll(*oss_px)
    gap = math.hypot((oss_map[0] - OSS[0]) * kx, (oss_map[1] - OSS[1]) * ky)

    # 沿藍線描路徑（藍色像素成本 1、其他 40）
    blue = (b - r >= 35) & (b >= 110) & (r <= 180) & (g <= 215)
    cost = np.where(blue, 1.0, 40.0)
    H, W = blue.shape

    def trace(s, t):
        s, t = (round(s[1]), round(s[0])), (round(t[1]), round(t[0]))
        D = np.full((H, W), np.inf)
        D[s] = 0
        prev, pq = {}, [(0, s)]
        while pq:
            d, u = heapq.heappop(pq)
            if u == t:
                break
            if d > D[u]:
                continue
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    v = (u[0] + dy, u[1] + dx)
                    if (dy or dx) and 0 <= v[0] < H and 0 <= v[1] < W:
                        nd = d + cost[v] * (1.414 if dx and dy else 1)
                        if nd < D[v]:
                            D[v], prev[v] = nd, u
                            heapq.heappush(pq, (nd, v))
        path = [t]
        while path[-1] != s:
            path.append(prev[path[-1]])
        return [to_ll(x, y) for x, y in LineString([(x, y) for y, x in path[::-1]]).simplify(1.5).coords]

    segs = []
    for f in FEEDERS:
        c = trace(pix[f], oss_px)
        segs.append({"name": f"{f}-Z01", "kind": "feeder", "coords": [tb[f]] + c[1:-1] + [list(OSS)]})
    for a, z in TRACED_LINKS:
        c = trace(pix[a], pix[z])
        segs.append({"name": f"{a}-{z}", "kind": "link", "coords": [tb[a]] + c[1:-1] + [tb[z]]})
    for s in STRINGS:
        for a, z in zip(s, s[1:]):
            segs.append({"name": f"{a}-{z}", "kind": "link", "coords": [tb[a], tb[z]]})
    covered = {x for s in STRINGS for x in s}
    if covered != set(tb) or len(segs) != 75:
        sys.exit(f"連接關係有誤：涵蓋 {len(covered)} 支、{len(segs)} 段（應為 75、75）")
    out = {
        "farm": "大彰化東南", "farm_id": "gc_se", "precision": "schematic",
        "method": __doc__.strip().split("\n\n")[1],
        "georef_error_m": {"median": round(float(np.median(err)), 1), "max": round(max(err), 1)},
        "oss": {"lon": OSS[0], "lat": OSS[1], "from": "業者附件的公告座標（航港局 113 年第 596 號航船布告）", "map_estimate": oss_map,
                "map_vs_official_m": round(gap)},
        "source_notice": "漁業署航船布告轉發：沃旭〈大彰化東南風場維護作業計畫〉附圖（內政部台內地字第 1140022450 號函）",
        "source_url": "https://www.fa.gov.tw/view.php?theme=Ship_notice&subtheme=&id=894",
        "related": [{"name": "航港局：大彰化東南、西南一階海纜保護工補強作業（115 年 6～10 月）作業計畫",
                     "url": "https://www.motcmpb.gov.tw/Information/Detail/495b574d-4181-406f-a81c-3999ed4ce22c?SiteId=1&NodeId=483"}],
        "segments": segs,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"校正誤差中位數 {out['georef_error_m']['median']} m、最大 {out['georef_error_m']['max']} m；"
          f"變電站附圖推估與公告座標相差 {round(gap)} m；{len(segs)} 段 → {OUT}")


if __name__ == "__main__":
    main(sys.argv[1])
