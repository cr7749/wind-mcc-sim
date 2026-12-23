#!/usr/bin/env python3
"""從交通部航港局礙航公告的附件圖面，整理彰芳／西島、海能、大彰化西南一階、台電二期的海纜配置。

都不是逐點公告的線位，輸出一律標成 schematic（示意）：
- 彰芳、西島：〈風場維護作業〉附圖，有風機編號、陣列海纜、7 條輸出海纜。用圖上 61 個風機點和 Sentinel-2 偵測位置校正。
  圖上沒標 40 號的點，但 39 號右邊的陣列海纜畫到 40 號的位置才接輸出海纜；衛星也在那裡偵測到風機。
  7 條輸出海纜在圖上並排、分不開，沿整束中線描圖後依圖上寬度等分排開。
- 海能：〈69kV海纜路徑圖及47台風機位置圖〉（工程圖），描 4 條輸出海纜；兩端用業者通報的端點座標。
- 大彰化西南一階：〈海纜保護工補強作業〉附圖（黑白掃描），描 6 條拉回變電站的海纜和 E10-D22。
  同排海纜被保護工的粗線蓋住，看不出每串在哪裡斷開；依同一張圖上、接法已知的大彰化東南推估（36 座分成 1～8 座一串）。
- 允能：公司《環境與社會管理計畫 R2》圖 2，用 80 支官方風機座標對位。
- 台電一期：環評〈第一次變更內容對照表〉（1080884A）附 11-9 頁圖 1，有坐標格線，直接讀座標。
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


def tpc1():
    """台電一期：環評〈第一次變更內容對照表〉附 11-9 頁圖 1（有 TWD97 格線、21 支風機編號與海纜路徑），放大後逐點人工判讀。
    座標是兩張放大圖的像素：a＝風機區，b＝往岸上的一段。"""
    a = lambda x, y: (172000 + (x - 533) * 2000 / 505.5, 2656000 - (y - 265) * 2000 / 505.7)
    b = lambda x, y: (174000 + (x - 352) * 2000 / 385.1, 2650000 - (y - 304) * 2000 / 385.1)
    P = {"A6": (880, 165), "A5": (728, 428), "A4": (577, 690), "A3": (425, 955), "A2": (319, 1242), "B6": (975, 285), "B5": (852, 500),
         "B4": (702, 762), "B3": (551, 1025), "B2": (428, 1307), "C6": (1128, 305), "C5": (976, 570), "C4": (826, 833), "C3": (673, 1097),
         "C1": (437, 1544), "D6": (1224, 425), "D5": (1100, 640), "D4": (950, 906), "D3": (798, 1168), "D2": (648, 1432), "D1": (547, 1609)}
    T = turbines("台電離岸風力第一期")
    pos, err = {}, []
    for k, p in P.items():
        d = {i: np.hypot(*(T[i] - a(*p))) for i in T}
        i = min(d, key=d.get)
        pos[k] = T[i]
        err.append(d[i])
    assert len({tuple(v) for v in pos.values()}) == 21 and max(err) < 50
    bend = {("A2", "A3"): [(425, 1050)], ("B2", "B3"): [(470, 1225), (487, 1135)], ("A6", "B6"): [(960, 203), (980, 240)],
            ("C6", "D6"): [(1195, 340), (1222, 370), (1228, 400)]}
    links = [x for s in "ABCD" for x in chain([f"{s}{i}" for i in range(1, 7) if f"{s}{i}" in P])] + [("A6", "B6"), ("C6", "D6")]
    segs = [{"farm_id": "tpc1", "name": f"{x}-{y}" + ("（聯絡）" if x[0] != y[0] else ""), "kind": "array",
             "coords": [ll(*pos[x])] + [ll(*a(*q)) for q in bend.get((x, y), [])] + [ll(*pos[y])]} for x, y in links]
    shore = (1362, 571)
    exp = {"A2": ([(317, 1345), (398, 1545), (425, 1582), (512, 1668), (560, 1695)], [(340, 321), (365, 333), (415, 377), (443, 389), (1120, 535)]),
           "B2": ([(428, 1385), (405, 1515), (408, 1545), (435, 1580), (520, 1665), (565, 1690)], [(345, 316), (372, 329), (425, 375), (450, 384), (1120, 528)]),
           "C1": ([(460, 1565), (525, 1628), (575, 1662), (615, 1674)], [(350, 299), (373, 312), (406, 354), (428, 366), (1120, 521)]),
           "D1": ([(570, 1632), (608, 1666)], [(355, 294), (378, 308), (412, 350), (432, 361), (1120, 516)])}
    for k, (p, q) in exp.items():
        segs.append({"farm_id": "tpc1", "name": f"輸出海纜 {k}-岸", "kind": "export",
                     "coords": [ll(*pos[k])] + [ll(*a(*c)) for c in p] + [ll(*b(*c)) for c in q + [shore]]})
    return rec("環境部環評書件：離岸風力發電第一期計畫環境影響說明書第一次變更內容對照表（109 年 4 月定稿本）附 11-9 頁圖 1",
               "https://eiadoc.moenv.gov.tw/public/documentDetail/1080884A", err,
               "線位依圖 1〈海纜路徑〉逐點判讀（施工前的細部設計圖），風機編號 A2～D6 是圖上的編號。", segs)


def yunneng():
    """允能：公司公開的《環境與社會管理計畫 R2》圖 2（1387×1620，有 TWD97 格線），放大後逐點人工判讀。
    圖上沒有風機編號，用官方座標對位；編號另以環評 1091043A 圖 4.2-2 核對過。
    a／b＝風場上下半部放大 4 倍、c＝出口段放大 8 倍的像素，換回原圖像素。"""
    a = lambda x, y: (150 + x / 4, 440 + y / 4)
    b = lambda x, y: (150 + x / 4, 820 + y / 4)
    c = lambda x, y: (560 + x / 8, 440 + y / 8)
    A = {1: (1105, 120), 6: (1817, 115), 14: (718, 510), 7: (912, 318), 8: (1015, 437), 9: (1163, 447), 10: (1327, 427), 11: (1476, 435), 12: (1640, 418),
         13: (1828, 357), 15: (528, 703), 16: (627, 797), 17: (815, 665), 18: (960, 737), 19: (1107, 747), 20: (1267, 760), 21: (1600, 715), 22: (1788, 635),
         23: (1395, 878), 24: (1567, 980), 25: (1752, 895), 26: (435, 1002), 27: (586, 1077), 28: (765, 963), 29: (935, 1035), 30: (1045, 1130), 31: (1198, 1145),
         32: (1710, 1190), 33: (390, 1283), 34: (580, 1300), 35: (735, 1268), 36: (797, 1493), 37: (1277, 1365), 38: (1517, 1333), 39: (1675, 1463), 75: (1067, 1440)}
    B = {40: (343, 42), 41: (515, 115), 42: (885, 110), 43: (1090, 118), 44: (1202, 205), 45: (1460, 118), 46: (1635, 217), 47: (298, 312), 48: (570, 320),
         49: (657, 473), 50: (255, 587), 51: (797, 604), 52: (978, 555), 53: (1168, 490), 54: (1415, 415), 55: (1597, 492), 56: (225, 850), 57: (437, 705),
         58: (1233, 703), 59: (1403, 685), 60: (1500, 795), 61: (225, 1090), 62: (530, 1045), 63: (710, 990), 64: (877, 977), 65: (980, 1102), 66: (1168, 1010),
         67: (1310, 1048), 68: (225, 1332), 69: (296, 1480), 70: (455, 1450), 71: (615, 1415), 72: (778, 1388), 73: (957, 1355), 74: (1127, 1297), 76: (895, 320),
         77: (400, 542), 78: (607, 745), 79: (413, 968), 80: (1063, 795)}
    px = {**{k: a(*v) for k, v in A.items()}, **{k: b(*v) for k, v in B.items()}}
    T = {int(k[3:]): v for k, v in turbines("允能").items()}
    assert len(T) == 80
    ks = sorted(px)
    M = np.linalg.lstsq(np.array([[*px[k], 1] for k in ks]), np.array([T[k] for k in ks]), rcond=None)[0]
    W = lambda p: ll(*(np.array([*p, 1]) @ M))
    err = [np.hypot(*(np.array([*px[k], 1]) @ M - T[k])) for k in ks]
    strings = [[1, 2, 3, 4, 5, 6], [14, 7, 8, 9, 10, 11], [26, 15, 16, 17, 18, 19, 12], [47, 40, 33, 27, 28, 29, 20], [48, 41, 34, 35, 30, 23, 21],
               [36, 75, 31, 24, 25, 22, 13], [77, 50, 56, 57, 49, 42, 37], [61, 79, 78, 51, 52, 76, 43], [62, 63, 64, 80, 53, 44, 38],
               [65, 66, 58, 59, 54, 45], [68, 69, 70, 71, 72, 73, 74], [67, 60, 55, 46, 39, 32]]
    assert sorted(x for s in strings for x in s) == list(range(1, 81))
    ba = {(7, 8): [(935, 282), (965, 278), (990, 295), (1020, 380)], (8, 9): [(1030, 468), (1062, 478), (1100, 462), (1130, 443)], (10, 11): [(1370, 430), (1430, 450)],
          (15, 16): [(550, 665), (580, 660), (605, 675), (635, 740)], (16, 17): [(650, 822), (682, 832), (712, 818), (765, 700), (780, 675)],
          (17, 18): [(845, 670), (905, 722), (930, 732)], (18, 19): [(995, 740), (1065, 763)],
          (19, 12): [(1125, 705), (1150, 687), (1440, 682), (1468, 660), (1565, 490), (1595, 455)], (28, 29): [(800, 962), (865, 1035), (890, 1050)],
          (29, 20): [(950, 990), (1050, 805), (1075, 793), (1220, 775)], (34, 35): [(597, 1272), (625, 1260), (700, 1267)], (35, 30): [(785, 1265), (1000, 1163)],
          (36, 75): [(820, 1492), (1020, 1460)], (75, 31): [(1082, 1395), (1180, 1175)], (31, 24): [(1225, 1110), (1515, 1012)], (24, 25): [(1590, 953), (1700, 915)],
          (25, 22): [(1767, 845), (1766, 670)], (22, 13): [(1800, 585), (1802, 390)], (39, 32): [(1687, 1405), (1687, 1225)]}
    bb = {(77, 50): [(360, 550), (290, 528), (270, 540)], (56, 57): [(250, 880), (275, 887), (300, 875), (410, 740)], (49, 42): [(680, 445), (865, 145)],
          (61, 79): [(250, 1080), (275, 1080), (300, 1065), (370, 1005)], (51, 52): [(835, 602), (930, 575)], (52, 76): [(985, 495), (912, 350)],
          (76, 43): [(905, 275), (1050, 150)], (62, 63): [(550, 1020), (565, 1010), (670, 990)], (63, 64): [(745, 988), (830, 998)], (53, 44): [(1178, 430), (1178, 235)],
          (65, 66): [(1000, 1070), (1120, 1030)], (66, 58): [(1182, 965), (1187, 715), (1205, 700)], (59, 54): [(1412, 630), (1390, 450)], (54, 45): [(1425, 360), (1437, 150)],
          (68, 69): [(245, 1360), (290, 1400), (303, 1425)], (69, 70): [(315, 1508), (345, 1518), (370, 1508), (420, 1450)], (70, 71): [(500, 1443), (590, 1415)],
          (71, 72): [(640, 1415), (730, 1415)], (72, 73): [(798, 1362), (815, 1353), (925, 1353)], (73, 74): [(1000, 1355), (1075, 1322)],
          (55, 46): [(1608, 435), (1612, 250)], (46, 39): [(1647, 165), (1647, -20)]}
    bend = {**{k: [a(*p) for p in v] for k, v in ba.items()}, **{k: [b(*p) for p in v] for k, v in bb.items()}}
    segs = [{"farm_id": "yunneng", "name": f"YUN{x:02d}-YUN{y:02d}" + ("（聯絡）" if (x, y) == (47, 77) else ""), "kind": "array",
             "coords": [ll(*T[x])] + [W(p) for p in bend.get((x, y), [])] + [ll(*T[y])]} for x, y in [l for s in strings for l in chain(s)] + [(47, 77)]]
    # 往岸上：六條平行線，給每個轉彎最外、最內兩點，中間等分
    lanes = {"台西": ([((671.3, 466.9), (682.5, 478.1)), ((742.5, 335), (752.5, 347)), ((1028.8, 183.8), (1035.6, 196.9)), ((1112.5, 160.3), (1110, 176))], (1148, 170)),
             "四湖": ([((654, 629), (663, 641)), ((977, 475), (974, 495))], (1014, 483))}
    out = {"台西": {6: [c(410, 225), c(460, 270), c(520, 318), c(560, 325), c(665, 325)], 11: [a(1490, 390), a(1510, 378), a(1650, 325), c(410, 470)],
                  12: [a(1655, 370), a(1662, 340), a(1680, 322), c(410, 492)], 20: [a(1285, 710), a(1305, 697), a(1440, 690), a(1465, 675), a(1670, 460), c(250, 620), c(285, 585), c(410, 520)],
                  21: [a(1618, 665), a(1628, 620), c(170, 790), c(275, 625), c(300, 600), c(410, 548)], 13: [c(405, 610), c(415, 580)]},
           "四湖": {37: [a(1290, 1310), a(1305, 1300), a(1685, 1090)], 43: [a(1110, 1610), a(1490, 1225), a(1520, 1205), a(1695, 1105)], 38: [a(1535, 1280), a(1545, 1255), a(1700, 1115)],
                  45: [a(1480, 1580), a(1490, 1540), a(1675, 1155), a(1705, 1125)],
                  74: [b(1145, 1270), b(1455, 725), b(1475, 680), b(1620, 0), a(1675, 1240), a(1688, 1165), a(1715, 1130)], 32: [a(1728, 1140), a(1735, 1122)]}}
    for land, d in out.items():
        bends, end = lanes[land]
        for i, (k, pts) in enumerate(d.items()):
            lane = [tuple(np.array(p) + (np.array(q) - p) * i / 5) for p, q in bends]
            segs.append({"farm_id": "yunneng", "name": f"輸出海纜 YUN{k:02d}-{land}", "kind": "export", "coords": [ll(*T[k])] + [W(p) for p in pts + lane + [end]]})
    return rec("允能風力發電《環境與社會管理計畫 R2》（2019-11-14）圖 2 Layout of Yunlin Offshore Wind Farm",
               "https://www.yunlin-offshore.com/files/20250313161015732.pdf", err,
               "線位依圖 2 逐點判讀；圖註明「反映當時規劃，日後可能變動」，不是竣工線位。", segs)


def main(cf, hn, sw):
    out = {"changfang": changfang(cf), "haineng": haineng(hn), "gc_sw": gc_sw(sw), "tpc2": tpc2(), "tpc1": tpc1(), "yunneng": yunneng()}
    for k, d in out.items():
        km = lambda c: sum(np.hypot(*(np.array(FWD.transform(*a)) - FWD.transform(*b))) for a, b in zip(c, c[1:])) / 1000
        print(k, "校正誤差", d["georef_error_m"], len(d["segments"]), "段",
              [(s["name"], round(float(km(s["coords"])), 1)) for s in d["segments"] if s["kind"] == "export" or "Z01" in s["name"]])
    json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main(*sys.argv[1:4])
