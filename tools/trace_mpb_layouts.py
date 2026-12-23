#!/usr/bin/env python3
"""從交通部航港局礙航公告的附件圖面，整理彰芳／西島、海能、大彰化西南一階、台電二期的海纜配置。

都不是逐點公告的線位，輸出一律標成 schematic（示意）：
- 彰芳、西島：〈風場維護作業〉附圖，有風機編號、陣列海纜、7 條輸出海纜。用圖上 61 個風機點和 Sentinel-2 偵測位置校正。
  圖上沒標 40 號的點，但 39 號右邊的陣列海纜畫到 40 號的位置才接輸出海纜；衛星也在那裡偵測到風機。
  7 條輸出海纜在圖上並排、分不開，沿整束中線描圖後依圖上寬度等分排開。
- 海能：〈69kV海纜路徑圖及47台風機位置圖〉（工程圖），描 4 條輸出海纜；兩端用業者通報的端點座標。
- 大彰化西南一階：〈海纜保護工補強作業〉附圖（黑白掃描），描 6 條拉回變電站的海纜和 E10-D22。
  同排海纜被保護工的粗線蓋住，看不出每串在哪裡斷開；依同一張圖上、接法已知的大彰化東南推估（36 座分成 1～8 座一串）。
- 台電二期：〈海纜鋪設作業〉圖 3、圖 4 的接線，風機之間用直線。

先跑過 build_geojson.py（要有各風場風機座標），描圖後再跑一次。

用法：python3 tools/trace_mpb_layouts.py 彰芳.pdf 海能.pdf 西南一階.pdf
輸出：data/raw/operator/mpb_layouts.json（附件的船員、聯絡人等個資不讀、不存）
"""
import heapq
import json
import os
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image
from pyproj import Transformer
from scipy import ndimage as ndi
from shapely.geometry import LineString

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "raw", "operator", "mpb_layouts.json")
FWD = Transformer.from_crs(4326, 3826, always_xy=True)
INV = Transformer.from_crs(3826, 4326, always_xy=True)
ll = lambda x, y: [round(v, 6) for v in INV.transform(x, y)]
dms = lambda d, m, s: d + m / 60 + s / 3600


def turbines(farm, pick=lambda i: True):
    fs = json.load(open(os.path.join(ROOT, "data", "turbines.geojson"), encoding="utf-8"))["features"]
    return {f["properties"]["id"]: np.array(FWD.transform(*f["geometry"]["coordinates"]))
            for f in fs if f["properties"]["farm"] == farm and pick(f["properties"]["id"])}


def image(pdf, page, num):
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(["pdfimages", "-f", str(page), "-l", str(page), "-png", pdf, os.path.join(d, "p")], check=True)
        return np.asarray(Image.open(os.path.join(d, sorted(os.listdir(d))[num])).convert("RGB")).astype(int)


def fit(P, W):
    P, W = np.asarray(P, float), np.asarray(W, float)
    M = np.linalg.lstsq(np.c_[P, np.ones(len(P))], W, rcond=None)[0]
    return M, np.hypot(*(np.c_[P, np.ones(len(P))] @ M - W).T)


def refine(P, W, M, limit):
    """圖上的點和已知風機反覆配對、重算仿射參數。"""
    P, W = np.asarray(P, float), np.asarray(W, float)
    for _ in range(30):
        Q = np.c_[P, np.ones(len(P))] @ M
        d = np.hypot(*(Q[:, None] - W[None]).transpose(2, 0, 1))
        j, ok = d.argmin(1), d.min(1) < limit
        M, err = fit(P[ok], W[j[ok]])
    return M, err


def to_px(M, p):
    return (np.array([*p, 1]) @ np.linalg.inv(np.c_[M, [0, 0, 1]]))[:2]


def trace(cost, s, t):
    """最小成本路徑；s、t 是 (x, y) 像素。"""
    H, W = cost.shape
    s, t = (round(s[1]), round(s[0])), (round(t[1]), round(t[0]))
    D, prev, pq = np.full((H, W), np.inf), {}, [(0, s)]
    D[s] = 0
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
    return np.array([(x, y) for y, x in path[::-1]], float)


def world(M, px, tol):
    q = np.c_[px, np.ones(len(px))] @ M
    return np.array(LineString(q).simplify(tol).coords)


def chain(ids):
    return list(zip(ids, ids[1:]))


def rec(notice, url, err, note, segs):
    e = None if err is None else {"median": round(float(np.median(err)), 1), "max": round(float(np.max(err)), 1)}
    return {"source_notice": notice, "source_url": url, "georef_error_m": e, "note": note, "segments": segs}


MPB = "https://www.motcmpb.gov.tw/Information/Detail/%s?SiteId=1&NodeId=483"

# 彰芳、西島：業者附圖的編號（同一排由西往東）
CF_ROWS = [range(1, 9), range(9, 17), range(17, 25), range(25, 33), [33, 34, 35, 39, 40],
           range(42, 49), range(50, 57), range(59, 65)]
CF_FEED = [8, 24, 32, 40, 48, 64]  # 輸出海纜接的風機，由北往南；最南邊一條是西島 458
CF_LINKS = (chain([8, 7, 6, 5, 4, 3]) + chain([8, 16, 15, 14, 13]) + chain([24, 23, 22, 21, 20, 12, 11, 2, 1, 10, 9, 17])
            + chain([32, 31, 30, 29, 28, 19, 10]) + chain([40, 39, 47, 46, 45, 44, 35, 27, 18, 17])
            + chain([48, 56, 55, 54, 53, 52, 43, 34, 26, 25, 33]) + chain([64, 63, 62, 61, 60, 59, 51, 50, 42, 33]))
XD_LINKS = chain([458, 461, 462, 460, 459])


def changfang(pdf):
    im = image(pdf, 1, 0)
    assert im.shape[1] == 1624, im.shape
    r, g, b = im[..., 0], im[..., 1], im[..., 2]
    dot = ((b > 200) & (r < 70) & (g < 70)) | ((r > 220) & (g < 60) & (b < 60))
    dot[:, 800:] = False
    lab, n = ndi.label(dot)
    size = ndi.sum(dot, lab, range(1, n + 1))
    P = [c[::-1] for c, s in zip(ndi.center_of_mass(dot, lab, range(1, n + 1)), size) if 20 <= s <= 200]
    cf, xd = turbines("彰芳"), turbines("西島")
    # 起始值：圖框的 TWD97 格線（160000、170000；2660000、2650000）
    x0, x1, y0, y1 = 375.7, 722.7, 560, 907.3
    sx, sy = 1e4 / (x1 - x0), -1e4 / (y1 - y0)
    M, err = refine(P, list(cf.values()) + list(xd.values()), np.array([[sx, 0], [0, sy], [160000 - sx * x0, 2660000 - sy * y0]]), 400)
    # 描輸出海纜（綠線）
    green = (g - r > 25) & (g - b > 12) & (r < 150)
    dist = ndi.distance_transform_edt(green)
    cost = np.where(green, 1 + 4 / (dist + .5), 60.0)
    cost[dot] = 5
    J, shore = (690, 594), (1337, 325)  # 7 條併成一束的地方、上岸點
    mid = trace(cost, J, shore)
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(mid, axis=0).T))]
    k = np.arange(0, len(mid), 12)
    k = np.r_[k[:-1], len(mid) - 1]
    c = np.c_[ndi.gaussian_filter1d(mid[:, 0], 5, mode="nearest"), ndi.gaussian_filter1d(mid[:, 1], 5, mode="nearest")][k]
    half = ndi.gaussian_filter1d(np.array([dist[int(y), int(x)] for x, y in mid]), 12, mode="nearest")[k]
    t = np.gradient(c, axis=0)
    t /= np.hypot(*t.T)[:, None]
    left = np.c_[t[:, 1], -t[:, 0]]  # 往東走時的北側（像素 y 向下）
    half *= np.clip((s[-1] - s[k]) / 25, .15, 1)  # 上岸處收攏
    segs = []
    for i, f in enumerate([f"CF{n:02d}" for n in CF_FEED] + ["XD458"]):
        p0 = (cf | xd)[f]
        lane = c + left * (half * (1 - i / 3) * .85)[:, None]
        head = trace(cost, to_px(M, p0), lane[0] if green[int(lane[0][1]), int(lane[0][0])] else J)
        w = world(M, np.r_[head[:-1], lane], 25)
        segs.append({"farm_id": "xidao" if f[0] == "X" else "changfang", "name": f"輸出海纜 {f}-岸", "kind": "export",
                     "coords": [ll(*p0)] + [ll(*q) for q in w[1:]]})
    for pre, links, fid in (("CF%02d", CF_LINKS, "changfang"), ("XD%d", XD_LINKS, "xidao")):
        for a, z in links:
            a, z = pre % a, pre % z
            segs.append({"farm_id": fid, "name": f"{a}-{z}", "kind": "array", "coords": [ll(*(cf | xd)[a]), ll(*(cf | xd)[z])]})
    used = {x for s_ in segs if s_["kind"] == "array" for x in s_["name"].split("-")}
    assert used == set(cf) | set(xd), used ^ (set(cf) | set(xd))
    return rec("交通部航港局礙航公告（更新20260192布告）：彰芳暨西島離岸風場維護作業附圖", MPB % "3548c3ec-4259-4ccd-b35e-101612dfcaa6", err,
               "接線、編號依業者附圖；相鄰風機之間用直線。7 條輸出海纜在圖上並排、分不開，沿整束描圖後依圖上寬度等分排開，"
               "個別線位可能差約 100～200 m。", segs)


def haineng(pdf):
    im = image(pdf, 4, 1)
    r, g, b = im[..., 0], im[..., 1], im[..., 2]
    T = turbines("海能")
    K = {"F2-A01": (471, 431), "F2-D06": (73, 817), "F2-B12": (560, 46), "F2-A06": (682, 175), "F2-D07": (162, 590), "F2-C04": (341, 374)}
    M, _ = fit(list(K.values()), [T[k] for k in K])
    mark = ndi.binary_opening(im.sum(2) < 330, np.ones((3, 4)))
    lab, n = ndi.label(mark)
    size = ndi.sum(mark, lab, range(1, n + 1))
    P = [c[::-1] for c, s in zip(ndi.center_of_mass(mark, lab, range(1, n + 1)), size) if 12 <= s <= 60 and c[1] < 720]
    M, err = refine(P, list(T.values()), M, 120)
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    from build_geojson import haineng_segments
    old = {n: (a, z) for n, a, z in haineng_segments() if n.startswith("TJB")}
    # 虛線細又淡，自動描圖會跳線；以下是放大 4 倍（D 另有 8 倍）逐點人工判讀，換回原圖像素
    a = lambda *p: [(380 + x / 4, 370 + y / 4) for x, y in p]
    paths = {
        "A": a((440, 320), (500, 385), (590, 497), (700, 540), (880, 610), (1095, 695), (1200, 735), (1240, 770)),
        "B": a((235, 185), (245, 225), (265, 265), (435, 465), (600, 530), (750, 585), (890, 640), (1085, 710), (1205, 750), (1240, 780)),
        "C": a((210, 482), (390, 495), (560, 553), (700, 605), (870, 668), (1080, 728), (1195, 760), (1240, 786)),
        "D": [(170 + x / 8, 480 + y / 8) for x, y in ((200, 1140), (420, 890), (580, 790), (690, 715), (750, 715), (860, 780), (950, 828),
                                                     (1030, 805), (1140, 765), (1820, 420))]
             + a((330, 516), (360, 514), (430, 535), (870, 690), (1070, 740), (1195, 770), (1240, 793)),
    }
    segs = []
    for s, p in paths.items():
        shore, sea = old[f"TJB-{s}01"]
        segs.append({"farm_id": "haineng", "name": f"TJB-{s}01", "kind": "export",
                     "coords": [shore] + [ll(*q) for q in (np.c_[p, np.ones(len(p))] @ M)[::-1]] + [sea]})
    return rec("交通部航港局礙航公告：海能風場陣列海纜及輸出海纜定期勘測，附〈69kV海纜路徑圖及47台風機位置圖〉",
               MPB % "f3fd146a-88eb-4b65-bdc9-721692fb8972", err, "兩端是業者通報的座標，中間沿工程圖描出。", segs)


def gc_sw(pdf):
    assert image(pdf, 1, 0).shape[:2] == (2345, 1661)
    T = turbines("大彰化西南")
    v = lambda x, y: ((.17 * 3306 + x * 2413.4 / 1900) * 1661 / 3306, (.16 * 4678 + y * 1216.3 / 957) * 2345 / 4678)
    corners = [((953, 112), (119, 54, 21.809), (24, 11, 33.740)), ((1720, 152), (120, 2, 17.029), (24, 11, 13.334)),
               ((1395, 605), (119, 58, 56.469), (24, 6, 54.230)), ((665, 571), (119, 51, 22.286), (24, 7, 8.782)),
               ((110, 63), (119, 45, 35.486), (24, 11, 55.858)), ((748, 436), (119, 52, 15.187), (24, 8, 26.895)),
               ((516, 421), (119, 49, 49.775), (24, 8, 33.952)), ((91, 95), (119, 45, 23.305), (24, 11, 38.241))]
    M, err = fit([v(*c[0]) for c in corners], [FWD.transform(dms(*c[1]), dms(*c[2])) for c in corners])
    oss = np.array([134512.607, 2673391.424])  # CHW02-Z01，沃旭 113-09 公告附表
    ids = {f"{i[0]}{int(i[1:]):02d}": i for i in T}
    # 人工判讀點（附圖左上放大圖的像素）。D 排的海纜是從下方接到排上、再往編號大的方向進風機，和大彰化東南 A 排相同
    paths = {
        "D06-Z01": [(1590, 262), (1560, 360), (1545, 480), (1545, 570)],
        "D07-Z01": [(1518, 262), (1507, 400), (1503, 520), (1515, 585)],
        "D14-Z01": [(1030, 232), (1130, 310), (1290, 410), (1445, 520), (1505, 590)],
        "E08-Z01": [(932, 630), (950, 570), (990, 540), (1050, 513), (1200, 525), (1370, 550), (1470, 580), (1520, 605)],
        "E02-Z01": [(1475, 670), (1500, 655), (1535, 645)],
        "E01-Z01": [(1632, 680), (1620, 660), (1580, 645)],
        "E10-D22": [(780, 615), (740, 560), (640, 420), (560, 310), (490, 230), (455, 200)],
    }
    out = []
    for name, p in paths.items():
        a, z = name.split("-")
        p = [v(x / 2.5 + 90, y / 2.5 + 60) for x, y in p]
        end = oss if z == "Z01" else T[ids[z]]
        out.append({"farm_id": "gc_sw", "name": name, "kind": "array",
                    "coords": [ll(*T[ids[a]])] + [ll(*q) for q in np.c_[p, np.ones(len(p))] @ M] + [ll(*end)]})
    n = lambda p, a, z: [f"{p}{i:02d}" for i in (range(a, z + 1) if a < z else range(a, z - 1, -1))]
    rows = [n("D", 6, 1), n("D", 7, 13), n("D", 14, 21), n("D", 22, 26), n("E", 2, 7), n("E", 8, 10)]
    for row in rows:
        for a, z in chain(row):
            out.append({"farm_id": "gc_sw", "name": f"{a}-{z}", "kind": "array", "coords": [ll(*T[ids[a]]), ll(*T[ids[z]])]})
    assert len(out) == 36, len(out)
    return rec("交通部航港局礙航公告：大彰化東南暨西南第一階段海纜保護工補強作業附圖", MPB % "495b574d-4181-406f-a81c-3999ed4ce22c", err,
               "拉回海上變電站的 6 條和跨排的 E10-D22 依黑白掃描附圖描出；同排相鄰風機用直線，每串在哪裡斷開是依大彰化東南的接法推估"
               "（附圖被保護工範圍的粗線蓋住）。", out)


def tpc2():
    T = turbines("台電離岸風力第二期")
    oss = np.array([169412.0618, 2664863.5553])
    S = {"A": [9, 8, 4, 1, 2, 5], "B": [10, 11, 7, 3, 6], "C": [17, 13, 12, 16, 20], "D": [22, 18, 14, 15, 19],
         "E": [21, 25, 29, 28, 24], "F": [26, 30, 31, 27, 23]}
    assert sorted(sum(S.values(), [])) == list(range(1, 32))
    tid = {int(k.split("-")[-1]): k for k in T}
    segs = []
    for s, ids in S.items():
        segs.append({"farm_id": "tpc2", "name": f"{s} 迴路 OSS-{ids[0]:02d}", "kind": "array", "coords": [ll(*oss), ll(*T[tid[ids[0]]])]})
        segs += [{"farm_id": "tpc2", "name": f"{s} 迴路 {a:02d}-{z:02d}", "kind": "array", "coords": [ll(*T[tid[a]]), ll(*T[tid[z]])]} for a, z in chain(ids)]
    for n, a, z in (("AB", 5, 6), ("CE", 20, 24), ("DF", 19, 23)):
        segs.append({"farm_id": "tpc2", "name": f"{n} 聯絡 {a:02d}-{z:02d}", "kind": "array", "coords": [ll(*T[tid[a]]), ll(*T[tid[z]])]})
    return rec("交通部航港局 115 年第 189 號航船布告：台電離岸風力第二期海纜鋪設作業，附件圖 3、圖 4", MPB % "5b7f2f6f-f838-44fa-89ef-670a63956d39", None,
               "6 個迴路（A～F）與 3 條迴路間聯絡海纜的接線依附件圖面，兩點之間用直線（施工中的設計配置）。", segs)


def main(cf, hn, sw):
    out = {"changfang": changfang(cf), "haineng": haineng(hn), "gc_sw": gc_sw(sw), "tpc2": tpc2()}
    for k, d in out.items():
        km = lambda c: sum(np.hypot(*(np.array(FWD.transform(*a)) - FWD.transform(*b))) for a, b in zip(c, c[1:])) / 1000
        print(k, "校正誤差", d["georef_error_m"], len(d["segments"]), "段",
              [(s["name"], round(float(km(s["coords"])), 1)) for s in d["segments"] if s["kind"] == "export" or "Z01" in s["name"]])
    json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main(*sys.argv[1:4])
