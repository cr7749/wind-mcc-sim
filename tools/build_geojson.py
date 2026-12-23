#!/usr/bin/env python3
"""
從海軍大氣海洋局「航船布告」的文字檔產生風場 GeoJSON。

輸入：data/raw/notices/<西元年後兩碼>-<號>.txt（由 PDF 以 pdftotext -layout 轉出）
      data/raw/notices/index.json（每份布告的日期、標題、網頁與 PDF 網址）
      data/raw/eia/greater_changhua_boundaries.tsv（大彰化四風場的環說書範圍點位，TWD97）
輸出：data/windfarms.geojson、data/turbines.geojson、data/lanes.geojson、data/cables.geojson

原則：
- 只用布告裡寫明的點位；不推測、不補點（例外都寫在 note 欄位）。
- 多邊形點序依布告的點位編號排序（PDF 是多欄排版，文字順序不等於點序）。
- 度分秒 → 十進位度，WGS84。

用法：python3 tools/build_geojson.py
"""
import json
import math
import os
import re
import sys
import unicodedata

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NOTICES = os.path.join(ROOT, "data", "raw", "notices")
OUT = os.path.join(ROOT, "data")

INDEX = json.load(open(os.path.join(NOTICES, "index.json"), encoding="utf-8"))

# 點位：「標籤  24°11'13.3"N., 120°02'17.0"E.」；容忍 PDF 裡把 ' 打成 . 的錯字
DMS = re.compile(
    r"""(\(?#?[A-Za-z0-9\-]{1,12}\)?)\s+"""
    r"""(\d{1,2})\s*°\s*(\d{1,2})\s*['.′’]\s*([\d.]+)\s*["″”]\s*N\.?\s*,?\s*"""
    r"""(\d{2,3})\s*°\s*(\d{1,2})\s*['.′’]\s*([\d.]+)\s*["″”]\s*E""")
# 海龍二號新增風機布告：「1. 24°01'54.7"N., 119°53'20.8"E.   (HL21-A01)」
DMS_TRAILING_ID = re.compile(
    r"""(\d{1,2})°(\d{1,2})'([\d.]+)"N\.,\s*(\d{2,3})°(\d{1,2})'([\d.]+)"E\.\s+\((HL[\w\-]+)\)""")
# 航行指南的度＋小數分：「(1)24°09’.96N, 120°12’.42E」
DM = re.compile(r"""\((\d+)\)\s*(\d{1,2})°(\d{1,2})[’'′]\.(\d+)N,\s*(\d{2,3})°(\d{1,2})[’'′]\.(\d+)E""")
LINE = re.compile(r"""([A-Z])\s*線：由\((\d{1,2})°(\d{1,2})[’'′]\.(\d+)N,\s*(\d{2,3})°(\d{1,2})[’'′]\.(\d+)E\)\s*至"""
                  r"""\((\d{1,2})°(\d{1,2})[’'′]\.(\d+)N,\s*(\d{2,3})°(\d{1,2})[’'′]\.(\d+)E\)""")

SKIP_HEADER = re.compile(r"^(點位|Point|附件|Attachment|\d\s*/\s*\d|連接|Joining|WGS84|符|本件|UNCLASS|編號|Item|風機編號|WTG)")


def dms(d, m, s):
    return int(d) + int(m) / 60 + float(s.rstrip(".")) / 3600


def dm(d, m, frac):
    return int(d) + float(f"{m}.{frac}") / 60


def r7(x):
    return round(x, 7)


def lines_of(key, dedup=True):
    """讀布告文字並去掉重複行（pdftotext 常把中英文版的同一行輸出兩次）。
    海纜點位表不去重：不同海纜段的點位行可能一字不差（例如 115 年第 109 號的 WB370／WB371）。"""
    seen, out = set(), []
    for l in open(os.path.join(NOTICES, f"{key}.txt"), encoding="utf-8").read().splitlines():
        if dedup and l in seen:
            continue
        seen.add(l)
        out.append(l)
    return out


def sections(key, dedup=True):
    """切出附件中的各段點位：[{'header': str, 'pts': [{'label','lat','lon','raw','row','col'}]}]"""
    ls = lines_of(key, dedup)
    i = next((k for k, l in enumerate(ls) if l.strip().startswith("附件") or "Attachment" in l), 0)
    secs, cur = [], {"header": "(top)", "pts": []}
    for row, l in enumerate(ls[i:]):
        found = DMS.findall(l)
        if found:
            for col, g in enumerate(found):
                cur["pts"].append({
                    "label": g[0].strip("()"),
                    "lat": r7(dms(*g[1:4])), "lon": r7(dms(*g[4:7])),
                    "raw": f"{g[1]}°{g[2]}'{g[3]}\"N {g[4]}°{g[5]}'{g[6]}\"E",
                    "row": row, "col": col,
                })
            continue
        s = l.strip()
        if not s or SKIP_HEADER.match(s):
            continue
        if cur["pts"] or cur["header"] == "(top)":
            secs.append(cur)
            cur = {"header": s, "pts": []}
        else:
            cur["header"] += " | " + s
    secs.append(cur)
    return [x for x in secs if x["pts"]]


def section(key, header_contains, dedup=True):
    hits = [s for s in sections(key, dedup) if header_contains in s["header"]]
    if len(hits) != 1:
        sys.exit(f"{key}: 找到 {len(hits)} 段符合「{header_contains}」，需要人工確認")
    return hits[0]["pts"]


def label_key(lab):
    m = re.match(r"^#?(\d+)$", lab)
    return (0, int(m.group(1)), "") if m else (1, 0, lab)


def ordered(pts):
    return sorted(pts, key=lambda p: label_key(p["label"]))


def notice_name(key):
    yy, no = key.split("-")
    roc = int("20" + yy) - 1911
    # (暫) 依 PDF 本文的布告編號行判定（網站清單標題偶有不一致）
    head = next((l for l in lines_of(key)[:12] if re.match(rf"^\s*{no}\s", l)), "")
    temp = "(暫)" if re.match(rf"^\s*{no}\s*\(暫\)", head) else ""
    return f"{roc} 年第 {no}{temp} 號航船布告"


def src(key):
    return {
        "source_notice": notice_name(key),
        "source_url": INDEX[key]["pdf"],
        "source_page": INDEX[key]["page"],
        "notice_date": INDEX[key]["date"],
    }


def ring(pts):
    coords = [[p["lon"], p["lat"]] for p in pts]
    return coords + [coords[0]]


def convex_hull(points):
    """Andrew monotone chain；points 為 [lon, lat]。"""
    pts = sorted(set(map(tuple, points)))
    if len(pts) < 3:
        return [list(p) for p in pts]

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower, upper = [], []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    hull = lower[:-1] + upper[:-1]
    return [list(p) for p in hull] + [list(hull[0])]


# 裝置容量：經濟部能源署「風力發電單一服務窗口」離岸頁（快照：data/raw/moeaea_offshore_2026-12-09.txt）
# 只列該頁有寫容量的風場（已完工者）；施工中風場該頁沒有資料，維持 null。
CAPACITY_URL = "https://ea01.moeaea.gov.tw/d0107/Dynamo"
CAPACITY = {
    "formosa1": 128, "tpc1": 109.2, "haineng": 376,
    "changfang": 547.2, "xidao": 48, "zhongneng": 294.5, "yunneng": 640,
}
CAPACITY_NOTE = {
    "changfang": "能源署公布彰芳西島合計 62 座、595.2 MW（9.6 MW/座，彰芳 57＋西島 5）；此處依座數拆算。",
    "xidao": "能源署公布彰芳西島合計 62 座、595.2 MW（9.6 MW/座，彰芳 57＋西島 5）；此處依座數拆算。",
}
# 能源署頁面沒有的，取自新聞報導（不是官方公告；併網後可能調整）
# fid: (MW, 來源名稱, 網址, 說明)
CAPACITY_NEWS = {
    "gc_se": (605.2, "Power Technology〈Greater Changhua Offshore Wind Farms〉",
              "https://www.power-technology.com/projects/greater-changhua-offshore-wind-farms/",
              "大彰化東南＝Greater Changhua 1。能源署頁面只公布東南＋西南第一階段合計 900 MW。"),
    "gc_sw": (631.9, "Power Technology〈Greater Changhua Offshore Wind Farms〉；offshoreWIND.biz 2026-09-01",
              "https://offshorewind.biz/2026/09/01/orsteds-920-mw-offshore-wind-project-in-taiwan-enters-final-commissioning-phase",
              "大彰化西南場址含第一階段（Greater Changhua 2a，294.8 MW，2024 完工）與第二階段（2b，337.1 MW，2026-09 完工）；此處為兩者相加。"),
    "gc_nw": (583, "offshoreWIND.biz 2026-09-01",
              "https://offshorewind.biz/2026/09/01/orsteds-920-mw-offshore-wind-project-in-taiwan-enters-final-commissioning-phase",
              "大彰化西北＝Greater Changhua 4；與西南第二階段合計 920 MW，2026-09 完工。"),
    "hailong2": (532, "Power Technology〈Hailong Offshore Wind Power Project〉",
                 "https://www.power-technology.com/projects/hailong-offshore-wind-power-project-taiwan/",
                 "海龍二號 2A 300 MW＋2B 232 MW（開發商 Northland 另有 2A 294 MW 的說法）。"),
    "hailong3": (512, "Power Technology〈Hailong Offshore Wind Power Project〉",
                 "https://www.power-technology.com/projects/hailong-offshore-wind-power-project-taiwan/", ""),
    "tpc2": (294.5, "科技新報〈台電離岸風電二期今開工〉",
             "https://technews.tw/2022/11/03/taipower-offshore-wind2/", "31 部 × 9.5 MW。"),
    "fengmiao1": (500, "Yahoo 股市〈渢妙一期風場與遠傳簽署企業購電協議，500MW 預定 2027 年底完工〉",
                  "https://tw.stock.yahoo.com/news/%E6%B8%A2%E5%A6%99-%E6%9C%9F%E9%A2%A8%E5%A0%B4%E8%88%87%E9%81%A0%E5%82%B3%E7%B0%BD%E7%BD%B2%E4%BC%81%E6%A5%AD%E8%B3%BC%E9%9B%BB%E5%8D%94%E8%AD%B0-500mw%E9%A0%90%E5%AE%9A2027%E5%B9%B4%E5%BA%95%E5%AE%8C%E5%B7%A5-234212250.html",
                  "區塊開發 3-1 期獲配，33 座風機。"),
    "fengmiao2": (600, "數位時代〈CIP 與東元「四度結婚」！砸 1,600 億元蓋風場〉",
                  "https://www.bnext.com.tw/article/93226/2026-cip-teco", "區塊開發 3-2 期，預計 2030 年併網。"),
    "haisheng3": (495, "壹蘋新聞網〈離岸風電區塊開發第1期容量分配今出爐〉（2022-12-30）",
                  "https://news.nextapple.com/finance/20221230/D5A0B83C27B73CDA10AA20D825EBD958", "區塊開發 3-1 期獲配容量（海盛風電，Formosa 4）。"),
    "gc_ne": (800, "科技新報〈風睿能源海廣 3-2 期獲配 800MW〉",
              "https://technews.tw/2024/08/06/sre-3-2-800mw/", "區塊開發 3-2 期獲配容量；場址最大潛能約 1 GW。"),
    "haixia": (600, "中央社〈不同意海峽一期風場展延 能源署：限期補件否則朝向解約〉",
               "https://www.cna.com.tw/news/afe/202502170241.aspx",
               "一期 300 MW（第二階段遞補）＋二期 300 MW（區塊開發 3-1 期）；一期據報已被解約。"),
    "haiding2": (600, "壹蘋新聞網〈離岸風電區塊開發第1期容量分配今出爐〉（2022-12-30）",
                  "https://news.nextapple.com/finance/20221230/D5A0B83C27B73CDA10AA20D825EBD958",
                 "區塊開發 3-1 期：500 MW＋100 MW 彈性容量。"),
    "huanyang": (440, "經濟日報（環洋／蔚藍海彰化，EDF 退場）",
                 "https://money.udn.com/money/story/5612/9452773",
                 "區塊開發 3-1 期獲配；EDF 已向能源署提出終止行政契約。"),
    "youde": (700, "數位時代〈離岸風電 3-2 期選商排序出爐〉",
              "https://www.bnext.com.tw/article/79700/the-selection-of-wind-power", "區塊開發 3-2 期（森崴能源）。"),
    "dadu1": (924, "工商時報（2026-10-14）",
              "https://wantrich.chinatimes.com/news/20261014900522-420501", "環評初審核可容量，不是最終建置容量。"),
}
CAPACITY_TEXT = {"fengmiao1_north": "容量併入渢妙一期"}

# ---------------------------------------------------------------- 能源署許可場址
# 經濟部能源署〈已取得有效之風力發電離岸系統設置同意證明文件或籌設許可之離岸風電場址座標〉，
# 從國家海洋資料庫及共享平台（NODASS）下載的 xlsx（檔案修改日 2025-07-16，對應該資料集 20250714 版），
# 轉存為 data/raw/moeaea/permitted_sites.tsv（TWD97 二度分帶）。
SITES_SRC = {
    "source_notice": "經濟部能源署〈已取得有效之風力發電離岸系統設置同意證明文件或籌設許可之離岸風電場址座標〉"
                     "（國家海洋資料庫及共享平台，20250714 版）",
    "source_url": "https://nodass.namr.gov.tw/data", "source_page": "https://nodass.namr.gov.tw/data",
    "notice_date": "2025-07-14",
}


def permitted_sites():
    from pyproj import Transformer
    tr = Transformer.from_crs(3826, 4326, always_xy=True)
    out = {}
    with open(os.path.join(ROOT, "data", "raw", "moeaea", "permitted_sites.tsv"), encoding="utf-8") as f:
        next(f)
        for line in f:
            # 原檔部分字是 CJK 相容字（例：U+F9EA 離），用 NFKC 正規化
            plan, _, pt, e, n = unicodedata.normalize("NFKC", line).rstrip("\n").split("\t")
            lon, lat = tr.transform(float(e), float(n))
            out.setdefault(plan, []).append((pt, r7(lon), r7(lat)))
    return out


def site_ring(pts, only=None):
    c = [[lon, lat] for pt, lon, lat in pts if only is None or pt in only]
    return c + [c[0]]


# 本專案風場 id → 能源署場址（計畫名稱, 只取部分點）
SITE_OF = {
    "tpc1": ("台電離岸風力第一期計畫", None),
    "formosa1": ("海洋示範風場計畫", None),
    "gc_sw": ("大彰化西南離岸風力發電計畫", None),
    "gc_se": ("大彰化東南離岸風力發電計畫", None),
    "gc_nw": ("大彰化西北離岸風力發電計畫", None),
    "hailong2": ("海龍二號離岸風力發電計畫(遴選)", None),
    "hailong3": ("海龍三號離岸風力發電計畫", None),
    "yunneng": ("允能雲林離岸風力發電廠興建計畫", None),
    "haineng": ("海能離岸風力發電計畫", None),
    "zhongneng": ("中能離岸風力發電開發計畫", None),
    "changfang": ("彰化彰芳離岸風力發電開發計畫第一期", None),
    "xidao": ("彰化西島離岸風力發電開發計畫", None),
    "tpc2": ("台電離岸風力第二期計畫", None),
    "fengmiao1": ("台中渢妙離岸風力發電計畫第一期", set("GHIJKL")),
    "gc_ne": ("海廣離岸風力發電計畫", None),
}
# 能源署名單裡、本專案原本沒有的計畫：都還沒有完工或施工布告；
# 開發中或暫停開發（依專案擁有者提供的現況標示）
NEW_SITES = [
    ("haixia", "海峽", "Haixia", "海峽離岸風力發電計畫", "暫停開發"),
    ("haisheng3", "海盛苗栗三", "Haisheng Miaoli 3", "海盛苗栗離岸風力發電計畫三", "開發中"),
    ("haiding2", "海鼎二", "Haiding 2", "海鼎二風力發電計畫", "暫停開發"),
    ("huanyang", "環洋", "Huanyang", "環洋離岸風力發電計畫", "暫停開發"),
    ("fengmiao2", "渢妙二號", "Fengmiao 2", "台中渢妙二號離岸風力發電計畫", "開發中"),
    ("youde", "又德", "Youde", "彰化又德離岸風力發電廠", "暫停開發"),
]


# ---------------------------------------------------------------- 風機
def turbines_from(key, header, farm, farm_en, id_prefix=""):
    feats = []
    for p in ordered(section(key, header)):
        feats.append({
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [p["lon"], p["lat"]]},
            "properties": {
                "id": f"{id_prefix}{p['label']}", "farm": farm, "farm_en": farm_en,
                "status": None, "precision": "turbines", "dms": p["raw"], **src(key),
            },
        })
    return feats


def turbines_trailing_id(key, farm, farm_en):
    feats, seen = [], set()
    for l in lines_of(key):
        for g in DMS_TRAILING_ID.findall(l):
            if g[6] in seen:
                continue
            seen.add(g[6])
            feats.append({
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [r7(dms(*g[3:6])), r7(dms(*g[0:3]))]},
                "properties": {
                    "id": g[6], "farm": farm, "farm_en": farm_en, "status": None,
                    "precision": "turbines",
                    "dms": f"{g[0]}°{g[1]}'{g[2]}\"N {g[3]}°{g[4]}'{g[5]}\"E", **src(key),
                },
            })
    if not feats:
        sys.exit(f"{key}: 沒有解析到風機")
    return feats


# ---------------------------------------------------------------- 環說書（大彰化）
EIA_URL = "https://eiadoc.moenv.gov.tw/public/documentDetail/{}"


def eia_points():
    """data/raw/eia/greater_changhua_boundaries.tsv → {farm_id: {'case','document','figure','pts':{點號:(lon,lat)}}}"""
    from pyproj import Transformer
    tr = Transformer.from_crs(3826, 4326, always_xy=True)  # TWD97 二度分帶（121 分帶）→ WGS84
    out = {}
    with open(os.path.join(ROOT, "data", "raw", "eia", "greater_changhua_boundaries.tsv"), encoding="utf-8") as f:
        next(f)
        for line in f:
            fid, _, case, doc, fig, pt, e, n = line.rstrip("\n").split("\t")
            lon, lat = tr.transform(float(e), float(n))
            d = out.setdefault(fid, {"case": case, "document": doc, "figure": fig, "pts": {}})
            d["pts"][pt] = (r7(lon), r7(lat))
    return out


def eia_src(d):
    return {"source_notice": f"環境部環評書件 {d['case']}《{d['document']}》{d['figure']}",
            "source_url": EIA_URL.format(d["case"]), "source_page": EIA_URL.format(d["case"]),
            "notice_date": None}


def eia_ring(d, order):
    c = [list(d["pts"][k]) for k in order]
    return c + [c[0]]


def build():
    farms, turbines = [], []

    sites = permitted_sites()

    def farm(fid, name, name_en, status, geom, precision, boundary_kind, key, note="",
             related=(), status_note="", source=None):
        if fid in SITE_OF:
            # 範圍改用能源署許可場址；原本的來源留作交叉比對
            from shapely.geometry import shape
            plan, only = SITE_OF[fid]
            new = {"type": "Polygon", "coordinates": [site_ring(sites[plan], only)]}
            a, b = shape(new), shape(geom)
            old_src = (source or src(key))["source_notice"]
            ov = a.intersection(b).area
            note = (f"範圍取自能源署許可場址（{plan}）。原本採用的 {old_src}（{boundary_kind}）與它重疊："
                    f"占場址 {ov / a.area:.0%}、占原範圍 {ov / b.area:.0%}。" + (" " + note if note else ""))
            related = [key or old_src, *[r for r in related if r != key]]
            geom, precision, boundary_kind, source, key = new, "boundary", "permitted_site", SITES_SRC, None
        farms.append({
            "type": "Feature",
            "geometry": geom,
            "properties": {
                "id": fid, "name": name, "name_en": name_en, "status": status,
                "capacity_mw": CAPACITY.get(fid) or CAPACITY_NEWS.get(fid, (None,))[0],
                "capacity_source": CAPACITY_URL if fid in CAPACITY else CAPACITY_NEWS.get(fid, (None, None, None))[2],
                "capacity_source_name": "經濟部能源署 風力發電單一服務窗口" if fid in CAPACITY
                                        else CAPACITY_NEWS.get(fid, (None, None))[1],
                "capacity_note": CAPACITY_NOTE.get(fid) or (CAPACITY_NEWS[fid][3] if fid in CAPACITY_NEWS else ""),
                "capacity_text": CAPACITY_TEXT.get(fid),
                "precision": precision, "boundary_kind": boundary_kind,
                **(source or src(key)),
                "related_notices": [r if not re.match(r"^\d{2}-\d+$", r) else notice_name(r) for r in related],
                "note": note, "status_note": status_note,
            },
        })

    # 1. 海洋示範（Formosa 1）：布告只有逐支風機座標，範圍取風機的凸包
    t = turbines_from("19-62", "風機位置", "海洋示範", "Formosa 1", "F1-")
    turbines += t
    farm("formosa1", "海洋示範", "Formosa 1", "運轉中",
         {"type": "Polygon", "coordinates": [convex_hull([f["geometry"]["coordinates"] for f in t])]},
         "turbines", "turbine_hull", "19-62",
         note="布告沒有風場範圍點位；多邊形是 22 支官方風機座標的凸包（外框），不是官方範圍。")

    # 2. 台電一期
    farm("tpc1", "台電離岸風力第一期", "Taipower Offshore Wind Phase 1", "運轉中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("22-199", "(B) 離岸風場區域")))]},
         "boundary", "farm_boundary", "22-199", related=["20-45"],
         note="風機座標取自 109 年第 45(暫) 號布告（台電海域風電施工處函）公告的 21 座風機安裝位置。")
    turbines += turbines_from("20-45", "21 座風機安裝作業", "台電離岸風力第一期",
                              "Taipower Offshore Wind Phase 1", "TPC1-")

    # 2b. 海能：布告只寫「風機安裝作業」沒寫風場名稱，依公開資訊對應（見 note）
    farm("haineng", "海能", "Formosa 2", "運轉中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("20-65", "風機安裝作業")))]},
         "boundary", "construction_area", "20-65", related=["21-29"],
         note="布告標題只寫「臺灣西部海域－海上工程」、附件為「風機安裝作業」範圍，沒寫風場名稱。"
              "苗栗外海的離岸風場只有海洋示範與海能；海洋示範的 22 座風機已在 108 年第 62 號布告公告完工，"
              "而本布告是 109 年 9 月起的風機安裝範圍，時間與能源署公布的海能（2023 年完工、47 座）相符，據此對應為海能。"
              "範圍為施工範圍（與海洋示範的風機外框不重疊）。",
         status_note="能源署風力發電單一服務窗口：2023 年完工、47 座。")
    turbines += haineng_turbines()

    # 3. 大彰化四個風場：範圍取自各自的環境影響說明書第四章（圖 4.2-1 的 TWD97 坐標表）。
    #    航船布告的完工範圍是把兩個風場合起來公告的（113 年第 145 號＝東南＋西南一階、
    #    115 年第 199 號＝西南＋西北），分不出個別風場，所以改用環說書。
    eia = eia_points()
    gc_common = ("環說書的範圍點位與航船布告互相吻合：東南的 15-1A、15-2A 即 113 年第 145 號布告的 (A)(B) 點；"
                 "西北＋西南的外框與 115 年第 199 號布告的 1～7 點一致（差距 ≤ 約 100 公尺）。")
    farm("gc_se", "大彰化東南", "Greater Changhua 1", "運轉中",
         {"type": "Polygon", "coordinates": [eia_ring(eia["gc_se"], ["15-1A", "15-2A", "15-3", "15-4"])]},
         "boundary", "eia_boundary", None, related=["24-145"], source=eia_src(eia["gc_se"]),
         note="依交通部航港局 106 年公告的預定航道修正後的範圍（15-1A、15-2A），原範圍的 15-1、15-2 已讓給航道。" + gc_common,
         status_note="113 年第 145 號布告公告完工（與西南第一階段合併公告）；能源署：東南＋西南一階合計 111 座、900 MW。")
    farm("gc_sw", "大彰化西南", "Greater Changhua 2a/2b", "運轉中",
         {"type": "Polygon", "coordinates": [eia_ring(eia["gc_sw"], ["14-1", "14-2", "14-3", "14-4"])]},
         "boundary", "eia_boundary", None, related=["24-145", "26-199"], source=eia_src(eia["gc_sw"]),
         note="範圍內分兩階段開發：第一階段 36 座（113 年第 145 號布告）、第二階段於 115 年第 199 號布告公告完工"
              "（該布告未列第二階段風機座標，turbines.geojson 的 E11～E18、F02～F17 由同一份布告的陣列海纜端點推得）。" + gc_common,
         status_note="一階 2024 完工（能源署與東南合計 900 MW）；二階 115 年第 199 號布告公告完工。")
    turbines += turbines_from("24-145", "A. 大彰化東南", "大彰化東南", "Greater Changhua 1")
    turbines += turbines_from("24-145", "B. 大彰化西南", "大彰化西南", "Greater Changhua 2a")
    farm("gc_nw", "大彰化西北", "Greater Changhua 4", "運轉中",
         {"type": "Polygon", "coordinates": [eia_ring(eia["gc_nw"], ["12-1", "12-2", "12-3", "12-4"])]},
         "boundary", "eia_boundary", None, related=["25-5", "26-199"], source=eia_src(eia["gc_nw"]),
         note=gc_common, status_note="115 年第 199 號布告公告完工，並列出 42 座風機座標。")
    turbines += turbines_from("26-199", "B. 大彰化西北風機位置", "大彰化西北", "Greater Changhua 4")
    farm("gc_ne", "海廣（大彰化東北場址）", "Haiguang (Greater Changhua 3 site)", "規劃中",
         {"type": "Polygon", "coordinates": [eia_ring(eia["gc_ne"], ["13-1A", "13-2A", "13-3", "13-4"])]},
         "boundary", "eia_boundary", None, source=eia_src(eia["gc_ne"]),
         note="能源署名單的「海廣離岸風力發電計畫」場址有 98% 落在大彰化東北環說書的範圍內，視為同一塊場址（範圍較小）。"
              "環說書範圍依預定航道修正（13-1A、13-2A）。" + gc_common,
         status_note="已取得籌設許可（能源署名單：海廣發電股份有限公司籌備處）；大彰化東北環說書已通過審查"
                     "（第一次差異分析報告 113 年 12 月定稿）；沒有施工布告，視為規劃中。")

    # 5. 中能
    farm("zhongneng", "中能", "Zhong Neng", "運轉中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("25-68", "A. 風場")))]},
         "boundary", "farm_boundary", "25-68")
    turbines += turbines_from("25-68", "B. 風機位置", "中能", "Zhong Neng")

    # 6. 允能
    farm("yunneng", "允能", "Yunneng", "運轉中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("25-101", "A. 風場")))]},
         "boundary", "farm_boundary", "25-101")
    turbines += turbines_from("25-101", "C. 風機位置", "允能", "Yunneng")
    turbines += satellite_turbines()

    # 7. 彰芳、西島：沒有完工布告；範圍用能源署許可場址（彰芳一、二期同一個場址，西島另一塊）。
    #    原本用 110 年第 97(暫) 號施工範圍去掉海纜廊道（第 7～36 點）的部分，留作比對。
    cf = {int(p["label"]): p for p in section("21-97", "(A) 海上工程")}
    cf_old = {"type": "Polygon", "coordinates": [ring([cf[i] for i in list(range(1, 7)) + list(range(37, 53))])]}
    cf_status = ("航船布告只到 113 年第 4(暫) 號（施工展延至 113-06-30），沒有完工布告；"
                 "能源署風力發電單一服務窗口：2024 年完工、62 座（彰芳 57＋西島 5）。")
    farm("changfang", "彰芳", "Changfang", "運轉中", cf_old, "boundary", "construction_area_trimmed", "21-97",
         related=["24-4"],
         note="能源署名單的彰芳第一期、第二期是同一組場址座標。航船布告的施工範圍是彰芳＋西島＋海纜廊道合在一起，"
              "比對時用的是本專案先前切掉廊道後的部分。",
         status_note=cf_status)
    farm("xidao", "西島", "Xidao", "運轉中", cf_old, "boundary", "construction_area_trimmed", "21-97",
         related=["24-4"],
         note="航船布告的施工範圍是彰芳＋西島＋海纜廊道合在一起，比對時用的是本專案先前切掉廊道後的部分（含彰芳）。",
         status_note=cf_status)

    # 8. 海龍二號
    farm("hailong2", "海龍二號", "Hai Long 2", "運轉中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("26-102", "A. 風場")))]},
         "boundary", "farm_boundary", "26-102", related=["26-122", "26-137", "26-156", "26-198"],
         status_note="115 年第 102 號公告風場完工，之後仍陸續公告新增風機（至 115 年第 198 號）。")
    turbines += turbines_from("26-102", "B. 風機位置", "海龍二號", "Hai Long 2")
    for k in ("26-122", "26-137", "26-156"):
        turbines += turbines_trailing_id(k, "海龍二號", "Hai Long 2")
    turbines += turbines_from("26-198", "風機位置", "海龍二號", "Hai Long 2")

    # 9. 海龍三號（範圍取自施工布告；狀態依完工併網報導）
    farm("hailong3", "海龍三號", "Hai Long 3", "運轉中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("24-34", "(B) 離岸風場-海龍三")))]},
         "boundary", "construction_area", "24-34", related=["25-189", "26-47"],
         status_note="海龍計畫 2026-11-17 宣布完工，二號、三號合計 73 座風機全數併網（工商時報、自由財經報導）；"
                     "預計 2027 年全面商轉。航船布告還沒有三號的完工公告，最後一份施工布告（115 年第 47(暫) 號）工期到 115-12-31。")

    # 10. 台電二期（施工範圍）
    farm("tpc2", "台電離岸風力第二期", "Taipower Offshore Wind Phase 2", "施工中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("26-61", "(A) 離岸風場-台電(第二期)")))]},
         "boundary", "construction_area", "26-61", related=["24-68", "25-30", "26-104"],
         status_note="範圍依 115 年第 61(暫) 號更新；工期依 115 年第 104(暫) 號展延至 115-12-31。")
    turbines += fa_turbines("tpc2_944_turbines.tsv", "944", "台電離岸風力第二期", "Taipower Offshore Wind Phase 2", "TPC2-")

    # 11. 渢妙一期（施工範圍）
    farm("fengmiao1", "渢妙一期", "Fengmiao 1", "施工中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("26-24", "(A) 海上工程")))]},
         "boundary", "construction_area", "26-24", related=["26-11", "26-57", "26-127"],
         note="布告標題只寫「臺灣西部海域－海上工程」；同一份布告佈放的浮標命名為 FEM1（渢妙第一期），"
              "115 年第 11 號布告的「渢妙第一期」虛擬浮標也落在此範圍邊上，據此對應。",
         status_note="工期依 115 年第 127(暫) 號展延至 116-03-31。")
    turbines += fa_turbines("fengmiao1_922_foundations.tsv", "922", "渢妙一期", "Fengmiao 1", "FM1-")

    farm("fengmiao1_north", "渢妙一期（北側場址）", "Fengmiao 1 (north site)", "規劃中",
         {"type": "Polygon", "coordinates": [site_ring(sites["台中渢妙離岸風力發電計畫第一期"], set("ABCDEF"))]},
         "boundary", "permitted_site", None, source=SITES_SRC,
         note="能源署名單的渢妙第一期場址有兩塊：南側 G～L 就是目前施工中的範圍，北側 A～F 沒有任何施工布告或作業通報。")

    # 能源署名單裡本專案原本沒有的計畫
    for fid, name, name_en, plan, status in NEW_SITES:
        farm(fid, name, name_en, status, {"type": "Polygon", "coordinates": [site_ring(sites[plan])]},
             "boundary", "permitted_site", None, source=SITES_SRC,
             note=f"能源署許可場址（{plan}）。",
             status_note={"暫停開發": "已取得設置同意證明文件或籌設許可，目前暫停開發；沒有施工或完工的航船布告。",
                          "開發中": "已取得設置同意證明文件或籌設許可，開發中；尚未找到海上施工的航船布告。"}[status])

    # 12. 大肚一號（規劃中）：公開的開發計畫文件附圖（TWD97 二度分帶＋經緯度度分秒，兩者互相吻合 ≤ 0.5 公尺）
    dadu = []
    with open(os.path.join(ROOT, "data", "raw", "public", "dadu1_boundary.tsv"), encoding="utf-8") as f:
        next(f)
        for line in f:
            _, no, _, _, lon_s, lat_s = line.rstrip("\n").split("\t")
            lo = re.findall(r"[\d.]+", lon_s)
            la = re.findall(r"[\d.]+", lat_s)
            dadu.append({"label": no, "lon": r7(dms(*lo)), "lat": r7(dms(*la))})
    farm("dadu1", "大肚一號", "Dadu 1", "規劃中",
         {"type": "Polygon", "coordinates": [ring(ordered(dadu))]},
         "boundary", "planned_area", None,
         note="開發計畫附圖的「本計畫風場」範圍 4 點；圖註說明第二階段初審時可能依實際設計調整。",
         source={"source_notice": "大肚一號開發計畫公開文件附圖", "source_url": None,
                 "source_page": None, "notice_date": None})

    # 風機繼承風場狀態
    status_by_farm = {
        "海洋示範": "運轉中", "台電離岸風力第一期": "運轉中", "大彰化東南": "運轉中",
        "大彰化西南": "運轉中", "大彰化西北": "運轉中", "中能": "運轉中",
        "允能": "運轉中", "海龍二號": "運轉中", "海能": "運轉中",
        "台電離岸風力第二期": "施工中", "渢妙一期": "施工中", "彰芳": "運轉中", "西島": "運轉中",
    }
    for f in turbines:
        f["properties"]["status"] = status_by_farm[f["properties"]["farm"]]
    return farms, turbines


# ---------------------------------------------------------------- 航道
def build_lanes():
    key = "25-142"
    text = "\n".join(lines_of(key))
    pts = {}
    for g in DM.findall(text):
        pts[int(g[0])] = [r7(dm(*g[4:7])), r7(dm(*g[1:4]))]

    def poly(nums):
        c = [pts[n] for n in nums]
        return {"type": "Polygon", "coordinates": [c + [c[0]]]}

    defs = [
        ("northbound", "北向巷道", "Northbound traffic lane", "lane", [1, 5, 6, 7, 8, 2], ""),
        ("southbound", "南向巷道", "Southbound traffic lane", "lane", [3, 9, 10, 4], ""),
        ("separation", "分隔區", "Separation zone", "separation_zone", [2, 8, 9, 3],
         "指南只列出 (2)(8)(3) 三點；補上南向巷道東界的 (9) 以閉合分隔區（同一份指南的共用點位）。"),
        ("east_buffer", "東側緩衝區", "East traffic buffer zone", "buffer_zone", [12, 13, 14, 7, 6, 5, 1], ""),
        ("west_buffer", "西側緩衝區", "West traffic buffer zone", "buffer_zone", [4, 10, 15, 11],
         "指南只列出 (4)(15)(11) 三點；補上南向巷道西界的 (10) 以閉合緩衝區（同一份指南的共用點位）。"),
    ]
    feats = []
    for fid, name, name_en, kind, nums, note in defs:
        feats.append({"type": "Feature", "geometry": poly(nums), "properties": {
            "id": fid, "name": name, "name_en": name_en, "kind": kind, "point_ids": nums,
            "precision": "boundary", "note": note, **src(key)}})
    for g in LINE.findall(text):
        a = [r7(dm(*g[4:7])), r7(dm(*g[1:4]))]
        b = [r7(dm(*g[10:13])), r7(dm(*g[7:10]))]
        feats.append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": [a, b]},
                      "properties": {"id": f"report_{g[0]}", "name": f"{g[0]} 報告線",
                                     "name_en": f"Reporting line {g[0]}", "kind": "reporting_line",
                                     "precision": "boundary", "note": "", **src(key)}})
    return feats



# ---------------------------------------------------------------- 海纜
CABLE_HEADER_SKIP = re.compile(r"^(\d+\s*/\s*\d+|[A-Z]\.\s*海纜\s*\(Submarine Cable\))$")


def cable_name(header):
    parts = [x.strip() for x in header.split(" | ")]
    parts = [x for x in parts if not CABLE_HEADER_SKIP.match(x) and not x.startswith("Amendment")]
    name = parts[-1] if parts else header
    name = re.sub(r"^.*附件\s*", "", name)               # 更正布告：「…附件(E) M string – WB370」
    name = re.sub(r"^\([A-Za-z]\)\s*", "", name)          # 「(a) CHW04-01」
    return name.replace("–", "-").strip() or header


def cable_lines(pts):
    """依文字順序切成數條線：同一段裡點號重複出現＝另一條（分支）線；每條依點號排序。"""
    lines, cur = [], []
    for p in pts:
        if any(q["label"] == p["label"] for q in cur):
            lines.append(cur)
            cur = []
        cur.append(p)
    lines.append(cur)
    return [[[q["lon"], q["lat"]] for q in ordered(l)] for l in lines if len(l) >= 2]


def _km(a, b):
    return ((((a[0] - b[0]) * 101.7) ** 2 + ((a[1] - b[1]) * 110.9) ** 2) ** 0.5)  # 北緯 24° 附近


def _length(cs):
    return sum(_km(cs[i], cs[i + 1]) for i in range(len(cs) - 1))


def _nearest_chain(cs):
    rest, out = cs[1:], [cs[0]]
    while rest:
        j = min(range(len(rest)), key=lambda i: _km(out[-1], rest[i]))
        out.append(rest.pop(j))
    return out


def clean_cable(coords, kind):
    """布告點位表的明顯錯誤處理（只動連接順序與切段，不新增、不移動任何點）。回傳 [(coords, [說明])]。"""
    notes = []
    uniq, far = [], 0
    for c in coords:
        if c in uniq:
            far += c != uniq[-1]          # 連續重複（同一點寫兩次）不算錯誤
            continue
        uniq.append(c)
    if far:
        notes.append(f"布告點位表有 {far} 點與前面非相鄰的點完全相同（疑似複製錯誤），已略過")
    coords = uniq
    chain = _nearest_chain(coords)
    if len(coords) > 2 and _length(coords) > 1.3 * _length(chain):
        notes.append(f"依點號連接會來回折返（{_length(coords):.1f} km），點號疑似排版錯置，改依點位遠近串接（{_length(chain):.1f} km）")
        coords = chain
    pieces, cur = [], [coords[0]]
    for a, b in zip(coords, coords[1:]):
        if kind == "array" and _km(a, b) > 3:
            pieces.append(cur)
            cur = []
        cur.append(b)
    pieces.append(cur)
    pieces = [x for x in pieces if len(x) >= 2]
    if len(pieces) > 1:
        notes.append(f"陣列海纜相鄰兩點相距超過 3 km（最大 {max(_km(a, b) for a, b in zip(coords, coords[1:])):.1f} km），"
                     "疑似誤植或混入其他海纜的點，分段呈現")
    return [(x, notes) for x in pieces]


def build_cables():
    feats = []

    def add_lines(key, farm_id, farm_name, keep, kind_of, note="", replace=None):
        replace = replace or {}
        for s in sections(key, dedup=False):
            if not keep(s["header"]):
                continue
            name = cable_name(s["header"])
            pts, skey = s["pts"], key
            if name in replace:
                pts, skey = replace[name], replace["_key"]
            k = kind_of(name)
            pieces = [pc for line in cable_lines(pts) for pc in clean_cable(line, k)]
            for i, (coords, qnotes) in enumerate(pieces):
                feats.append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": coords},
                              "properties": {"id": f"{key}:{name}" + (f"#{i + 1}" if i else ""), "name": name,
                                             "farm_id": farm_id, "farm": farm_name, "kind": k,
                                             "precision": "official_points", "note": note,
                                             "quality_note": "；".join(qnotes), **src(skey)}})

    def add_corridor(key, farm_id, farm_name, coords, name, note="", kind="corridor"):
        feats.append({"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [coords]},
                      "properties": {"id": f"{key}:{name}", "name": name, "farm_id": farm_id, "farm": farm_name,
                                     "kind": kind, "precision": "boundary", "note": note, "quality_note": "",
                                     **src(key)}})

    def is_array(name):
        return bool(re.search(r"string|Z0\d|\b[A-Z]\d{2}-[A-Z]\d{2}\b", name))

    kind = lambda n: "array" if is_array(n) else "export"
    not_farm = lambda h: not re.search(r"風場|風機|海纜廊道|Wind Farm|Wind Turbine", h)

    # 大彰化西北（CHW04）、西南二階（CHW02）：115 年第 199 號
    add_lines("26-199", "gc_nw", "大彰化西北", lambda h: not_farm(h) and "CHW04" in h, kind,
              note="CHW04 系列連接的 G／H／J 編號風機即同一份布告 B 段的大彰化西北風機。")
    add_lines("26-199", "gc_sw", "大彰化西南", lambda h: not_farm(h) and "CHW02" in h, kind,
              note="CHW02 系列連接的 E／F 編號風機不在西北風機清單內；布告標題為西北暨西南二階完工，據此歸為西南二階。")
    # 海龍二號：115 年第 102 號
    add_lines("26-102", "hailong2", "海龍二號", not_farm, kind)
    # 海龍三號：115 年第 109 號，其中 WB370、WB310 以 115 年第 147 號更正
    fix = {cable_name(s["header"]): s["pts"] for s in sections("26-147", dedup=False)}
    fix["_key"] = "26-147"
    add_lines("26-109", "hailong3", "海龍三號", not_farm, kind, replace=fix)
    # 中能：113 年第 88(暫) 號（中能發電＝中鋼公司佈放）
    add_lines("24-88", "zhongneng", "中能", lambda h: True, lambda n: "export",
              note="布告：「中能發電股份有限公司海纜已佈放完成」（英文版寫 China Steel Corporation）。")
    # 海洋示範：108 年第 55 號（風機串接後直接上岸，沒有海上變電站）
    add_lines("19-55", "formosa1", "海洋示範", lambda h: True, lambda n: "export",
              note="海洋示範沒有海上變電站，各組海纜串接風機後直接上岸；組內點號重新從 1 開始者為支線。")

    # 海能：業者〈海纜維護／巡查作業前通報〉（115 年 8 月）的逐段端點
    for name, a, b in haineng_segments():
        if name.startswith("TJB"):
            continue  # 文件只有起訖點；線位改用航港局公告的工程圖描線（layout_schematics）
        feats.append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": [a, b]},
                      "properties": {"id": f"haineng:{name}", "name": name, "farm_id": "haineng", "farm": "海能",
                                     "kind": "array", "precision": "operator_points",
                                     "note": "文件只列每段海纜的起訖點，這裡用直線連接。",
                                     "quality_note": "",
                                     **HAINENG_SRC}})

    # 渢妙一期：漁業署轉發的輸出海纜鋪設作業（每 1 公里一點，終點是海上變電站）
    from collections import OrderedDict
    fm = OrderedDict()
    for r in fa_table("fengmiao1_931_export_cables.tsv"):
        fm.setdefault(r["cable"], []).append([r["lon"], r["lat"]])
    for name, coords in fm.items():
        feats.append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": coords},
                      "properties": {"id": f"fa931:{name}", "name": name, "farm_id": "fengmiao1", "farm": "渢妙一期",
                                     "kind": "export", "precision": "operator_points",
                                     "note": "業者的海底電纜路線座標（KP 每 1 公里一點，TWD97），從岸端到海上變電站。",
                                     "quality_note": "", **fa_src("931")}})
    # 渢妙一期陣列海纜：內政部核定的〈海底電纜舖設路由坐標表〉（航港局公告附件），8 條各列出依序串接的風機與海上變電站
    fa = OrderedDict()
    with open(os.path.join(ROOT, "data", "raw", "operator", "fengmiao1_array_routes.tsv"), encoding="utf-8") as f:
        next(f)
        for ln in f:
            s_, node, lon, lat = ln.split()
            fa.setdefault(s_, []).append((node, [r7(float(lon)), r7(float(lat))]))
    for s_, nodes in fa.items():
        for (a, pa), (b, pb) in zip(nodes, nodes[1:]):
            feats.append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": [pa, pb]},
                          "properties": {"id": f"mpb261:{a}-{b}", "name": f"{s_} 迴路 {a}-{b}", "farm_id": "fengmiao1",
                                         "farm": "渢妙一期", "kind": "array", "precision": "operator_points",
                                         "note": "路由坐標表只列每條海纜依序經過的風機與海上變電站，中間用直線連接；工程預計到 116 年 9 月。",
                                         "quality_note": "", **mpb_src("a441901f-3fe0-4722-9429-ab0f2e3b8f3e",
                                         "114 年第 261 號航船布告〈台中渢妙離岸風力發電計畫海底電纜鋪設作業〉附件", "2025-05-27")}})
    # 台電二期：漁業署轉發的海纜鋪設作業，表 3 輸出海纜廊道（A1～A6 一側、A7～A12 另一側）
    t2c = {r["node"]: r for r in fa_table("tpc2_944_export_corridor.tsv")}
    feats.append({"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [
                      ring([t2c[f"A{i}"] for i in range(1, 13)])]},
                  "properties": {"id": "fa944:輸出海纜廊道", "name": "輸出海纜廊道（A1～A12）", "farm_id": "tpc2",
                                 "farm": "台電離岸風力第二期", "kind": "corridor", "precision": "boundary",
                                 "note": "業者附件表 3 的 TWD97 坐標（同表的 WGS84 欄 A7 以後明顯錯置，未採用）。115 年第 61(暫) 號航船布告的 (B) 海纜廊道有 99% 落在這個廊道內，所以只畫這份。",
                                 "quality_note": "", **fa_src("944")}})

    # 只有廊道（面）的風場
    add_corridor("24-145", "gc_se", "大彰化東南＋西南一階", ring(ordered(section("24-145", "B. 海纜廊道"))), "海纜廊道")
    yn = section("25-101", "B. 海纜廊道")
    for col, area in ((0, "A"), (1, "B")):
        pts = ordered([p for p in yn if p["col"] == col])
        # 另一側的起點＝（第 3 點以後）離第 1 點最近的點
        d2 = lambda q: (q["lon"] - pts[0]["lon"]) ** 2 + (q["lat"] - pts[0]["lat"]) ** 2
        n = min(range(2, len(pts)), key=lambda i: d2(pts[i]))
        side1, side2 = pts[:n], pts[n:]
        add_corridor("25-101", "yunneng", "允能", ring(side1 + side2[::-1]), f"海纜廊道 {area} 區",
                     note=f"布告分兩欄列出 (A)(B) 兩區；{area} 區第 1～{n} 點與第 {n + 1}～{len(pts)} 點各是廊道一側的邊"
                          f"（第 {n + 1} 點緊鄰第 1 點），連接一側再反向連回另一側成面。")
    add_corridor("22-199", "tpc1", "台電離岸風力第一期", ring(ordered(section("22-199", "(A) 海纜區域"))), "海纜區域",
                 kind="cable_area")
    # 台電二期的 115 年第 61(暫) 號布告 (B) 海纜廊道有 99% 落在上面漁業署附件的廊道內，只保留範圍較完整的那份。
    cf = {int(p["label"]): p for p in section("21-97", "(A) 海上工程")}
    add_corridor("21-97", "changfang", "彰芳", ring([cf[i] for i in range(6, 38)]), "海纜廊道（由施工範圍切出）",
                 note="110 年第 97(暫) 號施工範圍的第 6～37 點（往東延伸到彰化海岸的部分）；切線 6→37 是本專案所切。")
    feats += gc_se_schematic()
    feats += layout_schematics()
    return drop_copied_pieces(feats)


def mpb_src(nid, title, date=None):
    """交通部航港局礙航公告（附件只取座標與配置，不存聯絡人等個資）"""
    u = f"https://www.motcmpb.gov.tw/Information/Detail/{nid}?SiteId=1&NodeId=483"
    return {"source_notice": f"交通部航港局 {title}", "source_url": u, "source_page": u, "notice_date": date}


def layout_schematics():
    """從航港局公告附圖判讀的海纜（tools/trace_mpb_layouts.py）：彰芳／西島、海能輸出海纜、大彰化西南一階、台電二期。"""
    p = os.path.join(ROOT, "data", "raw", "operator", "mpb_layouts.json")
    if not os.path.exists(p):
        return []
    name = {"changfang": "彰芳", "xidao": "西島", "haineng": "海能", "gc_sw": "大彰化西南", "tpc2": "台電離岸風力第二期",
            "tpc1": "台電離岸風力第一期", "yunneng": "允能"}
    out = []
    for d in json.load(open(p, encoding="utf-8")).values():
        e = d["georef_error_m"]
        note = "示意線，非實際線位：" + d["note"] + (f"附圖校正誤差中位數約 {e['median']:.0f} m、最大約 {e['max']:.0f} m。" if e else "")
        for s in d["segments"]:
            nm = f"CHW02 {s['name']}" if s["farm_id"] == "gc_sw" else s["name"]
            out.append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": s["coords"]},
                        "properties": {"id": f"mpb:{s['farm_id']}:{s['name']}", "name": nm, "farm_id": s["farm_id"],
                                       "farm": name[s["farm_id"]], "kind": s["kind"], "precision": "schematic",
                                       "note": note + "不可用於航行或下錨判斷。", "quality_note": "",
                                       "source_notice": d["source_notice"], "source_url": d["source_url"],
                                       "source_page": d["source_url"], "notice_date": None}})
    return out


def split_direct_exports(cables, turbines):
    """中能、海洋示範沒有海上變電站，布告把「岸 → 第一支風機 → 逐支串接」寫成同一條線。
    在線最先經過（50 m 內）的那支風機處切開：岸到第一支＝輸出海纜，之後＝陣列海纜。
    布告在那支風機旁沒有列點時（中能 04B、18D），切點取線上離風機最近處，線形不變。"""
    def nearest(a, b, t):
        kx = math.cos(math.radians(t[1]))
        dx, dy = (b[0] - a[0]) * kx, b[1] - a[1]
        u = max(0, min(1, ((t[0] - a[0]) * kx * dx + (t[1] - a[1]) * dy) / ((dx * dx + dy * dy) or 1)))
        return u, [r7(a[0] + (b[0] - a[0]) * u), r7(a[1] + (b[1] - a[1]) * u)]

    out = []
    for f in cables:
        p = f["properties"]
        if p["farm_id"] not in ("zhongneng", "formosa1") or p["kind"] != "export":
            out.append(f)
            continue
        cs = f["geometry"]["coordinates"]
        pos = [t["geometry"]["coordinates"] for t in turbines if t["properties"]["farm"] == p["farm"]]
        gap = [min(_km(c, t) for t in pos) for c in cs]
        if gap[0] < gap[-1]:
            cs, gap = cs[::-1], gap[::-1]
        if gap[0] > 1:  # 起點在岸邊
            for i in range(len(cs) - 1):
                hits = [q for q in (nearest(cs[i], cs[i + 1], t) + (t,) for t in pos) if _km(q[1], q[2]) < 0.05]
                if hits:
                    _, q, t = min(hits, key=lambda h: h[0])
                    k = next((j for j in (i, i + 1) if _km(cs[j], t) < 0.05), None)
                    if k is None:
                        cs, k = cs[:i + 1] + [q] + cs[i + 1:], i + 1
                    break
            out.append({**f, "geometry": {"type": "LineString", "coordinates": cs[:k + 1]}})
            if k + 1 < len(cs):
                out.append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": cs[k:]},
                            "properties": {**p, "id": p["id"] + ":array", "name": p["name"] + " 場內", "kind": "array"}})
        else:  # 整條都在場內的支線
            out.append({**f, "properties": {**p, "kind": "array"}})
    return out


def gc_se_schematic():
    """大彰化東南陣列海纜示意線（tools/trace_gc_se_arrays.py 從沃旭維護作業計畫附圖判讀；非官方座標）。"""
    p = os.path.join(ROOT, "data", "raw", "operator", "gc_se_array_schematic.json")
    if not os.path.exists(p):
        return []
    d = json.load(open(p, encoding="utf-8"))
    e = d["georef_error_m"]
    note = (f"示意線，非實際線位：連接關係依沃旭維護作業計畫附圖判讀，附圖以官方風機座標校正（誤差中位數約 {e['median']:.0f} m、"
            f"最大約 {e['max']:.0f} m）。拉回海上變電站與跨排的海纜沿附圖描出，同排相鄰風機以直線連接。"
            f"海上變電站（Z01）位置是業者附件的公告座標，和附圖推估相差約 {d['oss']['map_vs_official_m']} m。不可用於航行或下錨判斷。")
    src = {"source_notice": d["source_notice"], "source_url": d["source_url"], "source_page": d["source_url"], "notice_date": None}
    return [{"type": "Feature", "geometry": {"type": "LineString", "coordinates": s["coords"]},
             "properties": {"id": f"gc_se_schematic:{s['name']}", "name": f"CHW01 {s['name']}",
                            "farm_id": "gc_se", "farm": "大彰化東南", "kind": "array", "precision": "schematic",
                            "note": note, "quality_note": "", **src}} for s in d["segments"]]


def drop_copied_pieces(feats):
    """陣列海纜被拆段（相鄰兩點相距 > 3 km）後，若多出來的那段每一點都和另一條海纜的點完全相同，
    就是布告把別條海纜的點複製進來（例：115 年第 199 號 CHW04-11 G03-G02 的第 10～13 點＝CHW04-04 Z01-J14 的尾段），
    直接略過，不畫成一段 13 公里外的孤立海纜。"""
    out = []
    for f in feats:
        p = f["properties"]
        if f["geometry"]["type"] == "LineString" and "#" in p["id"] and p["kind"] == "array":
            cs = f["geometry"]["coordinates"]
            twin = next((g for g in feats if g is not f and g["geometry"]["type"] == "LineString"
                         and g["properties"]["name"] != p["name"]
                         and all(c in g["geometry"]["coordinates"] for c in cs)), None)
            if twin:
                main = next(g for g in feats if g["properties"]["id"] == p["id"].split("#")[0])
                main["properties"]["quality_note"] = (
                    f"布告點位表最後 {len(cs)} 點和 {twin['properties']['name']} 的點完全相同、位置在 "
                    f"{_km(cs[0], main['geometry']['coordinates'][-1]):.0f} 公里外（疑似複製錯誤），已略過")
                continue
        out.append(f)
    return out


# ---------------------------------------------------------------- 由陣列海纜端點推得的風機
def cable_turbines(cables):
    """沒有公開逐支座標、但有陣列海纜逐段座標的風機：用海纜接到同一支風機的端點推得位置。
    方法先拿已有官方座標的風場驗證過：大彰化西北 42 座（端點與官方座標差 ≤ 約 35 m）、
    海龍二號 37 座（中位數 9 m、最大 21 m）。"""
    feats = []

    def add(farm, farm_en, tid, pts, src_props, note):
        # pts：[(座標, 是否為某段海纜的起點)]。各端點相距都在 150 m 內就平均；
        # 不一致時只用「從這支風機出發」那段的起點（布告的長段海纜尾端偶有漏列，例：CHW02-07 Z01-E15）。
        allp = [q for q, _ in pts]
        spread = max((_km(a, b) for a in allp for b in allp), default=0)
        good = allp if spread < 0.15 else ([q for q, st in pts if st] or allp)
        lon, lat = (r7(sum(q[i] for q in good) / len(good)) for i in (0, 1))
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]},
                      "properties": {"id": tid, "farm": farm, "farm_en": farm_en, "status": None,
                                     "precision": "cable_endpoints", "dms": "", "note": note,
                                     **{k: src_props[k] for k in ("source_notice", "source_url", "source_page", "notice_date")}}})

    # 大彰化西南第二階段：CHW02 各段海纜名稱就是兩端的風機編號（Z01＝海上變電站）
    ends = {}
    for f in cables:
        p = f["properties"]
        if p["farm_id"] != "gc_sw" or p["kind"] != "array" or "#" in p["id"] or p["precision"] == "schematic":
            continue
        m = re.search(r"\b([A-Z]\d\d)-([A-Z]\d\d)\b", p["name"])
        cs = f["geometry"]["coordinates"]
        for tid, pt, st in ((m.group(1), cs[0], True), (m.group(2), cs[-1], False)):
            if tid != "Z01":
                ends.setdefault(tid, []).append((pt, st))
    # 風機座標用業者函附的〈風機點位座標表〉（TWD97），和上面由海纜端點推得的位置互相核對
    official = {r["wtg"]: [r["lon"], r["lat"]] for r in fa_table("../operator/gc_sw2b_turbines.tsv")}
    assert set(official) == set(ends)
    for tid, c in sorted(official.items()):
        assert min(_km(c, q) for q, _ in ends[tid]) < 0.05, tid
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": c},
                      "properties": {"id": tid, "farm": "大彰化西南", "farm_en": "Greater Changhua 2b", "status": None,
                                     "precision": "turbines", "dms": "",
                                     "note": "業者附件的風機點位座標表（TWD97）；和 115 年第 199 號航船布告的陣列海纜端點相符（50 m 內）。",
                                     **mpb_src("feec8909-7b7c-4d83-8a4c-ab2b21fd3ae9", "礙航公告〈大彰化西南、西北離岸風電工程作業（至 115 年 10 月 31 日）〉附件四", None)}})
    assert len(ends) == 24, len(ends)

    # 海龍三號：每串（K、L…）的海纜依編號由海上變電站往外，第 k 段的終點＝第 k 支風機
    # （與海龍二號相同：A string 的 WB030 終點＝官方 HL21-A01、WB031 終點＝HL21-A02…）
    strings = {}
    for f in cables:
        p = f["properties"]
        if p["farm_id"] == "hailong3" and p["kind"] == "array" and "#" not in p["id"]:
            m = re.match(r"([A-Z]) string - WB(\d+)", p["name"])
            strings.setdefault(m.group(1), []).append((int(m.group(2)), f))
    n = 0
    for s in sorted(strings):
        segs = [f for _, f in sorted(strings[s], key=lambda x: x[0])]
        for k, f in enumerate(segs):
            pts = [(f["geometry"]["coordinates"][-1], False)]
            if k + 1 < len(segs):
                pts.append((segs[k + 1]["geometry"]["coordinates"][0], True))
            add("海龍三號", "Hai Long 3", f"HL3-{s}{k + 1:02d}", pts, f["properties"],
                "布告沒有逐支風機座標，由陣列海纜端點推得；編號是本專案依海纜串接順序（由海上變電站往外）所編，不是官方編號。")
            n += 1
    assert n == 36, n
    return feats


def connect_cable_ends(cables, turbines):
    """海纜名稱寫明接到哪支風機、但布告點位表最後一段漏列（終點離該風機 > 200 m）時，補一段直線接到風機。
    例：115 年第 199 號 CHW02-07 Z01-E15 的第 57～66 點是前面第 34～43 點的重複，真正的最後約 1 公里沒有列出。"""
    pos = {(t["properties"]["farm"], t["properties"]["id"]): t["geometry"]["coordinates"] for t in turbines}
    for f in cables:
        p = f["properties"]
        if f["geometry"]["type"] != "LineString" or p["kind"] != "array":
            continue
        m = re.search(r"\b([A-Z]\d\d)-([A-Z]\d\d)\b", p["name"])
        tgt = m and pos.get((p["farm"], m.group(2)))
        cs = f["geometry"]["coordinates"]
        if tgt and _km(cs[-1], tgt) > 0.2:
            gap = _km(cs[-1], tgt)
            cs.append(list(tgt))
            p["quality_note"] = "；".join(x for x in (p["quality_note"], f"布告點位到離 {m.group(2)} 還有 {gap:.1f} 公里處就結束，"
                                                      f"最後一段以直線接到 {m.group(2)}（路線為推估）") if x)


FA_PAGE = "https://www.fa.gov.tw/view.php?theme=Ship_notice&subtheme=&id={}"
FA_FILE = "https://www.fa.gov.tw/redirect_file.php?theme=Ship_notice&id={}"
# 農業部漁業署「航船布告」（轉發業者作業通報）：view id → (標題, 附件 id, 作業開始日)
FA = {
    "1046": ("海能離岸風力發電廠海纜維護作業案（115 年 8 月 20 日至 9 月 20 日）", "25348", "2026-08-20"),
    "944": ("台電離岸風力發電第二期計畫風場財物採購帶安裝之海纜鋪設作業案", "23584", "2026-04-01"),
    "922": ("「台中渢妙離岸風力發電計畫第一期」水下基礎及海上變電站安裝安全區域設置範圍及施工位置", "23036", "2026-02-01"),
    "931": ("渢妙離岸風力發電公司輸出海纜鋪設作業案", "23308", "2026-03-03"),
}


def fa_src(vid):
    title, att, date = FA[vid]
    return {"source_notice": f"農業部漁業署航船布告〈{title}〉附件", "source_url": FA_FILE.format(att),
            "source_page": FA_PAGE.format(vid), "notice_date": date}


def fa_table(name):
    """data/raw/fa/*.tsv（從漁業署附件只抽出座標表，TWD97 二度分帶）→ [dict]，另加 lon/lat"""
    from pyproj import Transformer
    tr = Transformer.from_crs(3826, 4326, always_xy=True)
    rows = []
    with open(os.path.join(ROOT, "data", "raw", "fa", name), encoding="utf-8") as f:
        head = next(f).rstrip("\n").split("\t")
        for line in f:
            r = dict(zip(head, line.rstrip("\n").split("\t")))
            lon, lat = tr.transform(float(r["twd97_e"]), float(r["twd97_n"]))
            r["lon"], r["lat"] = r7(lon), r7(lat)
            rows.append(r)
    return rows


def fa_turbines(name, vid, farm, farm_en, prefix):
    feats = []
    for r in fa_table(name):
        if not re.match(r"^(\d+|\d\d[A-Z])$", r["wtg"]):
            continue  # 海上變電站另外處理
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [r["lon"], r["lat"]]},
                      "properties": {"id": f"{prefix}{r['wtg']}", "farm": farm, "farm_en": farm_en, "status": None,
                                     "precision": "turbines", "dms": "", **fa_src(vid)}})
    return feats


HAINENG_FILE = os.path.join(ROOT, "data", "raw", "operator", "haineng_cable_inspection_2026-08.txt")
HAINENG_SRC = fa_src("1046")


def haineng_segments():
    """每段海纜在 PDF 表格裡是「起點／編號／終點」三行，左右兩欄各一組。"""
    C = re.compile(r"E(\d+)°\s*(\d+)'\s*([\d.]+)\"\s+N(\d+)°\s*(\d+)'\s*([\d.]+)\"")
    L = re.compile(r"\b(TJB-[A-D]\d\d|[A-D]\d\d-[A-D]\d\d)\b")
    cols = ([], [])
    for ln in open(HAINENG_FILE, encoding="utf-8").read().splitlines():
        for m in C.finditer(ln):
            g = [float(x) for x in m.groups()]
            cols[m.start() >= 50].append(("c", [round(g[0] + g[1] / 60 + g[2] / 3600, 7),
                                                round(g[3] + g[4] / 60 + g[5] / 3600, 7)]))
        for m in L.finditer(ln):
            cols[m.start() >= 45].append(("l", m.group(1)))
    segs = []
    for t in cols:
        for i, (k, v) in enumerate(t):
            if k == "l":
                assert t[i - 1][0] == "c" and t[i + 1][0] == "c", v
                segs.append((v, t[i - 1][1], t[i + 1][1]))
    assert len(segs) == 51, len(segs)
    return segs


def haineng_turbines():
    """海能沒有公開的逐支風機座標：用海纜巡查通報裡每段海纜接到同一支風機的端點取平均。"""
    ends = {}
    for name, a, b in haineng_segments():
        x, y = name.split("-")
        for wtg, pt in ((x, a), (y, b)):
            if wtg != "TJB":
                ends.setdefault(wtg, []).append(pt)
    feats = []
    for wtg in sorted(ends):
        pts = ends[wtg]
        lon, lat = (round(sum(p[i] for p in pts) / len(pts), 7) for i in (0, 1))
        feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]},
                      "properties": {"id": f"F2-{wtg}", "farm": "海能", "farm_en": "Formosa 2", "status": None,
                                     "precision": "cable_endpoints", "dms": "", **HAINENG_SRC}})
    assert len(feats) == 47, len(feats)
    return feats


NOT_FOUND = [
    ("大彰化東北", "航船布告中沒有找到（尚未施工）；範圍改用環說書。"),
    ("大彰化東南、西南一階、台電二期、彰芳、西島的實際海纜線位", "官方文件都沒有逐條座標，只公告廊道或範圍（面）。陣列海纜（與彰芳、西島的 7 條輸出海纜）依業者附圖畫成示意線"
     "（precision: schematic，見 cables.geojson 說明；tools/trace_gc_se_arrays.py、tools/trace_mpb_layouts.py）。"
     "大彰化西南一階每串在哪裡斷開是推估的：附圖的同排海纜被保護工範圍的粗線蓋住。"
     "大彰化東南、西南一階、台電二期的輸出海纜仍只有廊道。航港局西南二階公告附件另有大彰化海纜走廊座標表（22 點）：西北、西南二階的輸出海纜有 99% 以上在裡面，與已畫的廊道大半重疊，不另外畫。"),
    ("允能、台電一期的實際海纜線位", "官方公告只有廊道或區域。兩場的陣列與輸出海纜依公開配置圖畫成示意線（precision: schematic）："
     "允能用公司《環境與社會管理計畫 R2》圖 2（2019 年規劃圖；YUN44、YUN56 兩支後來的公告座標和圖上差約 0.1 km，線的端點以公告座標為準），"
     "台電一期用環評書件 1080884A 的圖 1（109 年設計圖）。都不是竣工線位；輸出海纜全段落在公告的廊道內。"),
    ("海龍三號的官方逐支風機座標", "航港局公告附件只有風場範圍與海纜廊道；風機仍由布告的陣列海纜端點推得，編號為本專案自編。"
     "2026-12-23 用航港局 115 年第 72 號公告（2ab11a41-92cd-473f-969a-e09a0c212214，附件有海龍二、三號範圍角點與海纜總圖）核對：範圍與本站相差 6 m 以內，73 支風機全在範圍內，陣列與輸出海纜和總圖走向一致（總圖約 90 m／像素，只能驗證走向，不能提高座標精度）。公告的廊道只有 6 點、省略中間轉折，會切掉部分實際海纜，所以不畫。"),
    ("2026-12 補查的範圍", "2026-12-11 把海軍大氣海洋局航船布告 2,372 則的標題篩過，2019 年以後與風場、海纜有關而尚未收錄的 159 則逐份全文搜尋；"
     "2026-12-22 再查交通部航港局礙航公告中與風電有關的 173 則、共 252 份 PDF 附件（約 2023 年中以前的公告已下架）。"
     "漁業署、國土測繪圖資（ocean.moi.gov.tw）、航標系統（aton.motcmpb.gov.tw）、台電二期專網"
     "這次的雲端環境連不上，未查。2026-12-23 另查環評書件查詢系統（海龍三號、大彰化、台電二期變更書件中看過的章節沒有海纜或逐支風機座標；海龍三號 1100723A 圖 4.1-1 有大彰化東南與台電二期的近岸段，但那是 2018 年提案草圖，未採用）"
     "與 OpenStreetMap（風場與海纜區都是引用同一批航船布告，沒有更多海纜線位）。"),
    ("漁業署航船布告 114 年 7 月以前的通報", "網站只保留約一年半（列表 12 頁、id 852 起），較舊的頁面已無法開啟。"),
    ("彰芳、西島的官方風機座標", "沒有完工布告；環說書（1060631A、1060581A）第四章位置圖只有示意圖，沒有坐標表。"
     "turbines.geojson 裡這兩場的風機改用 Sentinel-2 衛星影像偵測（precision: satellite_detected，非官方座標）。"),
    ("大彰化競價", "航船布告中沒有找到可對應的名稱。"),
    ("規劃中、開發中、暫停開發場址的風機", "海廣、渢妙一期北側、海峽、海盛苗栗三、海鼎二、環洋、渢妙二號、又德、大肚一號都還沒有風機。"
     "2026-12-10 用 tools/detect_turbines_s2.py 對這 9 處各查了 8 個日期的 Sentinel-2 影像，範圍內都沒有任何固定的亮點"
     "（結果 0 點，存於 data/raw/satellite/s2_turbines.json），和沒有施工布告的情況一致。"),
    ("台電〈離岸風力區塊開發共同廊道 GPS 點位座標〉", "www.taipower.com.tw 回應 403（拒絕自動下載），未取得。"),
    ("〈彰化風場航行空間船舶交通服務指南〉（links.taichung.gov.tw）", "連線被重置，未取得；但同一份指南的全文已收錄在"
     " 114 年第 142 號航船布告，lanes.geojson 用的是那份。"),
]


def sources_md(farms, turbines, lanes, cables):
    from collections import Counter, OrderedDict
    out = ["# 資料來源（由 tools/build_geojson.py 產生，請勿手動修改）", "",
           "風場範圍以經濟部能源署〈已取得有效之風力發電離岸系統設置同意證明文件或籌設許可之離岸風電場址座標〉為準"
           "（國家海洋資料庫及共享平台 https://nodass.namr.gov.tw/data 下載，20250714 版，TWD97 轉 WGS84，"
           "原始點位在 `data/raw/moeaea/permitted_sites.tsv`）；每座風場的 note 記錄了它和原本來源（航船布告、環說書）的重疊比例。"
           "名單上沒有的大肚一號仍用開發計畫附圖。", "",
           "風機、海纜、航道主要來自海軍大氣海洋局「航船布告」（WGS84，公開資訊），網頁："
           "https://navy.mnd.gov.tw/AboutUs/Partner_List.aspx?ID=30197", "",
           "大彰化四個風場原本的範圍來自環境部環評書件查詢系統的各風場環境影響說明書第四章（TWD97 二度分帶坐標表，"
           "轉成 WGS84），點位與出處存於 `data/raw/eia/`。", "",
           "彰芳／西島的接線與編號、大彰化西南二階風機座標、渢妙一期陣列海纜路由、台電二期接線、海能輸出海纜、兩座海上變電站座標"
           "來自交通部航港局礙航公告的附件（https://www.motcmpb.gov.tw/ ），只存座標表與描圖結果（`data/raw/operator/`）。", "",
           "海能、台電二期、渢妙一期的海纜與風機位置來自農業部漁業署「航船布告」轉發的業者作業通報附件"
           "（https://www.fa.gov.tw/list.php?theme=Ship_notice），只抽出座標表存於 `data/raw/fa/`、`data/raw/operator/`"
           "（附件裡的船員名冊等個資沒有收錄）。", "",
           "`precision`：`boundary`＝官方範圍點位、`turbines`＝由逐支風機座標推得、`cable_endpoints`＝由陣列海纜端點推得、"
           "`satellite_detected`＝Sentinel-2 衛星影像偵測（非官方座標）、`approximate`＝推估（目前沒有）。",
           "`boundary_kind`：`permitted_site`＝能源署許可場址、`farm_boundary`＝完工布告的風場範圍、`construction_area`＝施工範圍（可能含海纜廊道）、"
           "`turbine_hull`＝官方風機座標的外框、`planned_area`＝開發計畫的規劃範圍、"
           "`eia_boundary`＝環說書的風場範圍、`construction_area_trimmed`＝施工範圍去掉海纜廊道。", "",
           "## windfarms.geojson", "",
           "| 風場 | 狀態 | 容量 MW | 容量來源 | 範圍類型 | 來源布告 | 相關布告 | 說明 |", "|---|---|---|---|---|---|---|---|"]
    for f in farms:
        p = f["properties"]
        note = " ".join(x for x in (p["note"], p["status_note"]) if x)
        out.append(f"| {p['name']}（{p['name_en']}） | {p['status']} | {p['capacity_mw'] or p['capacity_text'] or '—'} | "
                   f"{('[' + p['capacity_source_name'] + '](' + p['capacity_source'] + ')') if p['capacity_source'] else '—'}"
                   f"{('：' + p['capacity_note']) if p['capacity_note'] else ''} | {p['boundary_kind']} | "
                   f"{('[' + p['source_notice'] + '](' + p['source_url'] + ')') if p['source_url'] else p['source_notice']} | {'、'.join(p['related_notices']) or '—'} | {note or '—'} |")
    out += ["", "## turbines.geojson", "", "| 風場 | 風機數 | 來源布告 |", "|---|---|---|"]
    groups = OrderedDict()
    for f in turbines:
        p = f["properties"]
        groups.setdefault(p["farm"], OrderedDict()).setdefault(p["source_notice"], [0, p["source_url"]])[0] += 1
    for farm, notices in groups.items():
        total = sum(v[0] for v in notices.values())
        refs = "、".join((f"[{k}]({v[1]})" if v[1] else k) + f"（{v[0]} 支）" for k, v in notices.items())
        out.append(f"| {farm} | {total} | {refs} |")
    derived = OrderedDict()
    for f in turbines:
        if f["properties"]["precision"] == "cable_endpoints":
            derived[f["properties"]["farm"]] = derived.get(f["properties"]["farm"], 0) + 1
    out += ["", "`precision: cable_endpoints` 的風機沒有公開逐支座標，是由陣列海纜接到同一支風機的端點推得："
            + "、".join(f"{k} {v} 支" for k, v in derived.items()) + "。"
            "這個方法先用有官方座標的風場驗證過（大彰化西北端點與官方座標差 ≤ 約 35 m；海龍二號中位數 9 m、最大 21 m），"
            "推得的位置也和 Sentinel-2 衛星影像（2026-10-01）上的風機一致。海龍三號的編號是本專案依海纜串接順序自編，不是官方編號。"]
    sat = OrderedDict()
    for f in turbines:
        if f["properties"]["precision"] == "satellite_detected":
            sat[f["properties"]["farm"]] = sat.get(f["properties"]["farm"], 0) + 1
    if sat:
        any_sat = next(f for f in turbines if f["properties"]["precision"] == "satellite_detected")["properties"]
        out += ["", "`precision: satellite_detected` 的風機**不是官方座標**：彰芳、西島沒有完工布告，環說書也只有示意圖，"
                "所以用 `tools/detect_turbines_s2.py` 在 Sentinel-2 L2A 影像（Element84 Earth Search，AWS 公開資料）"
                f"上偵測風機亮點（{'、'.join(f'{k} {v} 支' for k, v in sat.items())}，影像 {any_sat['image_dates']}）。"
                "做法：近紅外波段找比周圍海面亮很多的點，多個日期都出現在同一處（50 m 內）才採用，"
                "並排除風場範圍外與鄰近風場的風機。先用有官方座標的中能（31/31）與大彰化東南（75/75）驗證，"
                "位置差中位數約 10 m、最大約 15 m。數量與能源署公布的彰芳 57＋西島 5＝62 座一致。"
                "編號依業者〈風場維護作業〉附圖（航港局公告附件）。原始結果在 `data/raw/satellite/s2_turbines.json`。"
                "Contains modified Copernicus Sentinel data。"]
    out += ["", "## lanes.geojson", "",
            f"彰化風場航行空間（分道通航制）與報告線，全部取自 [{lanes[0]['properties']['source_notice']}]"
            f"({lanes[0]['properties']['source_url']}) 附錄的〈彰化風場航行空間船舶交通服務指南〉。", ""]
    for f in lanes:
        if f["properties"]["note"]:
            out.append(f"- {f['properties']['name']}：{f['properties']['note']}")
    out += ["", "## cables.geojson", "",
            "`kind`：`export`＝輸出海纜（海上變電站或風機到岸）、`array`＝陣列海纜（風機之間、風機到海上變電站）、"
            "`corridor`＝海纜廊道（面）、`cable_area`＝海纜區域（面）。線段依布告點號連接。", "",
            "| 風場 | 輸出海纜 | 陣列海纜 | 廊道／區域 | 來源布告 | 說明 |", "|---|---|---|---|---|---|"]
    by = OrderedDict()
    for f in cables:
        p = f["properties"]
        g = by.setdefault(p["farm"], {"export": 0, "array": 0, "area": 0, "src": OrderedDict(), "notes": []})
        g["area" if p["kind"] in ("corridor", "cable_area") else p["kind"]] += 1
        g["src"][p["source_notice"]] = p["source_url"]
        if p["note"] and p["note"] not in g["notes"]:
            g["notes"].append(p["note"])
    for farm, g in by.items():
        refs = "、".join(f"[{k}]({v})" if v else k for k, v in g["src"].items())
        out.append(f"| {farm} | {g['export'] or '—'} | {g['array'] or '—'} | {g['area'] or '—'} | {refs} | "
                   f"{' '.join(g['notes']) or '—'} |")
    q = [f for f in cables if f["properties"].get("quality_note")]
    if q:
        out += ["", "布告點位表的明顯錯誤與處理方式（沒有移動任何布告點位；只有 Z01-E15 補了一段推估直線，已在該線註明）：", ""]
        out += [f"- {f['properties']['farm']} {f['properties']['name']}（{f['properties']['source_notice']}）："
                f"{f['properties']['quality_note']}" for f in q]
    out += ["", "## 找不到或未採用", ""]
    out += [f"- **{a}**：{b}" for a, b in NOT_FOUND]
    out += ["", "## 原始資料", "",
            "`data/raw/notices/` 是用到的布告 PDF 以 `pdftotext -layout` 轉出的文字，`index.json` 有每份的網頁與 PDF 網址。"
            "", "## 其他來源", "",
            f"- 裝置容量 `capacity_mw`：經濟部能源署〈風力發電單一服務窗口〉離岸頁 {CAPACITY_URL}"
            "（快照 `data/raw/moeaea_offshore_2026-12-09.txt`）。該頁沒有的（施工中、開發中、規劃中、暫停開發與大彰化各場址拆分）"
            "取自新聞報導，各風場的出處見上表「容量來源」；新聞數字不是官方公告，未來可能調整。",
            "- 大肚一號範圍：公開的開發計畫文件附圖（TWD97 二度分帶與經緯度兩欄互相吻合），點位存於 `data/raw/public/dadu1_boundary.tsv`。", ""]
    return "\n".join(out)


# ---------------------------------------------------------------- 衛星影像偵測（彰芳、西島）
SAT_DET = os.path.join(ROOT, "data", "raw", "satellite", "s2_turbines.json")
SAT_PREFIX = {"changfang": ("彰芳", "Changfang", "CF"), "xidao": ("西島", "Xidao", "XD")}
SAT_NOTE = ("Sentinel-2 衛星影像偵測，非官方座標。多個日期的影像裡同一處都出現風機亮點才採用；"
            "位置誤差約 10～15 m（用中能 31 座、大彰化東南 75 座的官方座標驗證：全部找到，中位數約 10 m、最大約 15 m）。"
            "編號依業者〈風場維護作業〉附圖；附圖的風機點和偵測位置相差中位數 9 m（圖上 61 點、最大 55 m）。")
# 偵測結果由北往南、由西往東的順序 → 業者附圖的編號（彰芳沒有 36～38、41、49、57、58 號）
SAT_IDS = {"changfang": [*range(1, 36), 39, 40, *range(42, 49), *range(50, 57), *range(59, 65)],
           "xidao": [458, 459, 460, 461, 462]}


def satellite_turbines():
    """彰芳、西島沒有公開逐支風機座標（沒有完工布告，環說書只有示意圖），
    改用 tools/detect_turbines_s2.py 從 Sentinel-2 影像偵測的結果。"""
    if not os.path.exists(SAT_DET):
        return []
    d = json.load(open(SAT_DET, encoding="utf-8"))
    feats = []
    for fid, (farm, farm_en, prefix) in SAT_PREFIX.items():
        r = d["farms"].get(fid)
        if not r:
            continue
        dates = sorted(x["datetime"][:10] for x in r["dates"])
        # 由北往南、同一排由西往東編號（約 300 m 一排）
        pts = sorted(r["points"], key=lambda q: (-round(q["lat"] / 0.003), q["lon"]))
        for i, q in enumerate(pts, 1):
            feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [r7(q["lon"]), r7(q["lat"])]},
                          "properties": {"id": f"{prefix}{SAT_IDS[fid][i - 1]:02d}", "farm": farm, "farm_en": farm_en, "status": None,
                                         "precision": "satellite_detected", "dms": "", "note": SAT_NOTE,
                                         "detect_hits": f"{q['hits']}/{q['of']}",
                                         "image_dates": f"{dates[0]}～{dates[-1]}（{len(dates)} 個日期）",
                                         "source_notice": "Sentinel-2 L2A 影像偵測（非官方座標）",
                                         "source_url": "https://registry.opendata.aws/sentinel-2-l2a-cogs/",
                                         "source_page": None, "notice_date": d["generated"][:10],
                                         "attribution": d["attribution"]}})
    return feats


def fc(features, name):
    return {"type": "FeatureCollection", "name": name, "features": features}


def main():
    farms, turbines = build()
    lanes = build_lanes()
    cables = build_cables()
    extra = cable_turbines(cables)
    status = {f["properties"]["name"]: f["properties"]["status"] for f in farms}
    for t in extra:
        t["properties"]["status"] = status[t["properties"]["farm"]]
    turbines += extra
    connect_cable_ends(cables, turbines)
    cables = split_direct_exports(cables, turbines)
    for fname, data in (("windfarms", farms), ("turbines", turbines), ("lanes", lanes), ("cables", cables)):
        with open(os.path.join(OUT, f"{fname}.geojson"), "w", encoding="utf-8") as f:
            json.dump(fc(data, fname), f, ensure_ascii=False, indent=1)
        print(f"data/{fname}.geojson: {len(data)} features")
    with open(os.path.join(OUT, "SOURCES.md"), "w", encoding="utf-8") as f:
        f.write(sources_md(farms, turbines, lanes, cables))
    print("data/SOURCES.md")


if __name__ == "__main__":
    main()
