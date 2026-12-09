#!/usr/bin/env python3
"""
從海軍大氣海洋局「航船布告」的文字檔產生風場 GeoJSON。

輸入：data/raw/notices/<西元年後兩碼>-<號>.txt（由 PDF 以 pdftotext -layout 轉出）
      data/raw/notices/index.json（每份布告的日期、標題、網頁與 PDF 網址）
輸出：data/windfarms.geojson、data/turbines.geojson、data/lanes.geojson

原則：
- 只用布告裡寫明的點位；不推測、不補點（例外都寫在 note 欄位）。
- 多邊形點序依布告的點位編號排序（PDF 是多欄排版，文字順序不等於點序）。
- 度分秒 → 十進位度，WGS84。

用法：python3 tools/build_geojson.py
"""
import json
import os
import re
import sys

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


def lines_of(key):
    """讀布告文字並去掉重複行（pdftotext 常把中英文版的同一行輸出兩次）。"""
    seen, out = set(), []
    for l in open(os.path.join(NOTICES, f"{key}.txt"), encoding="utf-8").read().splitlines():
        if l in seen:
            continue
        seen.add(l)
        out.append(l)
    return out


def sections(key):
    """切出附件中的各段點位：[{'header': str, 'pts': [{'label','lat','lon','raw'}]}]"""
    ls = lines_of(key)
    i = next((k for k, l in enumerate(ls) if l.strip().startswith("附件") or "Attachment" in l), 0)
    secs, cur = [], {"header": "(top)", "pts": []}
    for l in ls[i:]:
        found = DMS.findall(l)
        if found:
            for g in found:
                cur["pts"].append({
                    "label": g[0].strip("()"),
                    "lat": r7(dms(*g[1:4])), "lon": r7(dms(*g[4:7])),
                    "raw": f"{g[1]}°{g[2]}'{g[3]}\"N {g[4]}°{g[5]}'{g[6]}\"E",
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


def section(key, header_contains):
    hits = [s for s in sections(key) if header_contains in s["header"]]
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
    "formosa1": 128, "tpc1": 109.2, "haineng": 376, "gc_se_sw1": 900,
    "changfang_xidao": 595.2, "zhongneng": 294.5, "yunneng": 640,
}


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


def build():
    farms, turbines = [], []

    def farm(fid, name, name_en, status, geom, precision, boundary_kind, key, note="",
             related=(), status_note="", source=None):
        farms.append({
            "type": "Feature",
            "geometry": geom,
            "properties": {
                "id": fid, "name": name, "name_en": name_en, "status": status,
                "capacity_mw": CAPACITY.get(fid),
                "capacity_source": CAPACITY_URL if fid in CAPACITY else None,
                "precision": precision, "boundary_kind": boundary_kind,
                **(source or src(key)),
                "related_notices": [notice_name(k) for k in related],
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

    # 3. 大彰化東南＋西南（一階）
    farm("gc_se_sw1", "大彰化東南及西南（第一階段）", "Greater Changhua 1 & 2a", "運轉中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("24-145", "A. 風場")))]},
         "boundary", "farm_boundary", "24-145",
         note="布告以單一範圍公告大彰化東南（75 座）與西南一階（36 座）。")
    turbines += turbines_from("24-145", "A. 大彰化東南", "大彰化東南", "Greater Changhua 1")
    turbines += turbines_from("24-145", "B. 大彰化西南", "大彰化西南（第一階段）", "Greater Changhua 2a")

    # 4. 大彰化西南（一、二階）＋西北（115 年完工布告）
    farm("gc_sw_nw", "大彰化西南及西北", "Greater Changhua 2a/2b & 4", "運轉中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("26-199", "A. 風場")))]},
         "boundary", "farm_boundary", "26-199", related=["25-5"],
         note="115 年第 199 號完工布告的風場範圍，涵蓋整個西南（一、二階）與西北，"
              "因此與 113 年第 145 號的「東南及西南一階」範圍在西南一階部分重疊（官方資料本身如此）。"
              "施工期間 114 年第 5(暫) 號布告曾分別公告西南二階與西北的施工範圍。"
              "布告只列出西北 42 座風機座標，西南二階風機未列。")
    turbines += turbines_from("26-199", "B. 大彰化西北風機位置", "大彰化西北", "Greater Changhua 4")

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

    # 7. 彰芳西島：只有施工範圍（含海纜廊道到岸邊），沒有完工布告
    farm("changfang_xidao", "彰芳西島", "Changfang & Xidao", "運轉中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("21-97", "(A) 海上工程")))]},
         "boundary", "construction_area", "21-97", related=["24-4"],
         note="範圍是施工範圍，包含延伸到彰化海岸的海纜廊道，不是風場本體範圍。"
              "同一份布告的浮標命名為「彰芳」「西島」，據此對應風場名稱。",
         status_note="航船布告只到 113 年第 4(暫) 號（施工展延至 113-06-30），沒有完工布告；"
                     "能源署風力發電單一服務窗口：2024 年完工、62 座（彰芳 57＋西島 5）。")

    # 8. 海龍二號
    farm("hailong2", "海龍二號", "Hai Long 2", "運轉中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("26-102", "A. 風場")))]},
         "boundary", "farm_boundary", "26-102", related=["26-122", "26-137", "26-156", "26-198"],
         status_note="115 年第 102 號公告風場完工，之後仍陸續公告新增風機（至 115 年第 198 號）。")
    turbines += turbines_from("26-102", "B. 風機位置", "海龍二號", "Hai Long 2")
    for k in ("26-122", "26-137", "26-156"):
        turbines += turbines_trailing_id(k, "海龍二號", "Hai Long 2")
    turbines += turbines_from("26-198", "風機位置", "海龍二號", "Hai Long 2")

    # 9. 海龍三號（施工範圍）
    farm("hailong3", "海龍三號", "Hai Long 3", "施工中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("24-34", "(B) 離岸風場-海龍三")))]},
         "boundary", "construction_area", "24-34", related=["25-189", "26-47"],
         status_note="施工期依 115 年第 47(暫) 號布告展延至 115-12-31。")

    # 10. 台電二期（施工範圍）
    farm("tpc2", "台電離岸風力第二期", "Taipower Offshore Wind Phase 2", "施工中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("26-61", "(A) 離岸風場-台電(第二期)")))]},
         "boundary", "construction_area", "26-61", related=["24-68", "25-30", "26-104"],
         status_note="範圍依 115 年第 61(暫) 號更新；工期依 115 年第 104(暫) 號展延至 115-12-31。")

    # 11. 渢妙一期（施工範圍）
    farm("fengmiao1", "渢妙一期", "Fengmiao 1", "施工中",
         {"type": "Polygon", "coordinates": [ring(ordered(section("26-24", "(A) 海上工程")))]},
         "boundary", "construction_area", "26-24", related=["26-11", "26-57", "26-127"],
         note="布告標題只寫「臺灣西部海域－海上工程」；同一份布告佈放的浮標命名為 FEM1（渢妙第一期），"
              "115 年第 11 號布告的「渢妙第一期」虛擬浮標也落在此範圍邊上，據此對應。",
         status_note="工期依 115 年第 127(暫) 號展延至 116-03-31。")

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
        "大彰化西南（第一階段）": "運轉中", "大彰化西北": "運轉中", "中能": "運轉中",
        "允能": "運轉中", "海龍二號": "運轉中",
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


NOT_FOUND = [
    ("大彰化東北", "航船布告中沒有找到。"),
    ("大彰化競價", "航船布告中沒有找到可對應的名稱。"),
    ("台電〈離岸風力區塊開發共同廊道 GPS 點位座標〉", "www.taipower.com.tw 回應 403（拒絕自動下載），未取得。"),
    ("〈彰化風場航行空間船舶交通服務指南〉（links.taichung.gov.tw）", "連線被重置，未取得；但同一份指南的全文已收錄在"
     " 114 年第 142 號航船布告，lanes.geojson 用的是那份。"),
]


def sources_md(farms, turbines, lanes):
    from collections import Counter, OrderedDict
    out = ["# 資料來源（由 tools/build_geojson.py 產生，請勿手動修改）", "",
           "所有座標都來自海軍大氣海洋局「航船布告」（WGS84，公開資訊），網頁："
           "https://navy.mnd.gov.tw/AboutUs/Partner_List.aspx?ID=30197", "",
           "`precision`：`boundary`＝官方範圍點位、`turbines`＝由逐支風機座標推得、`approximate`＝推估（目前沒有）。",
           "`boundary_kind`：`farm_boundary`＝完工布告的風場範圍、`construction_area`＝施工範圍（可能含海纜廊道）、"
           "`turbine_hull`＝官方風機座標的外框、`planned_area`＝開發計畫的規劃範圍。", "",
           "## windfarms.geojson", "",
           "| 風場 | 狀態 | 容量 MW | 範圍類型 | 來源布告 | 相關布告 | 說明 |", "|---|---|---|---|---|---|---|"]
    for f in farms:
        p = f["properties"]
        note = " ".join(x for x in (p["note"], p["status_note"]) if x)
        out.append(f"| {p['name']}（{p['name_en']}） | {p['status']} | {p['capacity_mw'] or '—'} | {p['boundary_kind']} | "
                   f"{('[' + p['source_notice'] + '](' + p['source_url'] + ')') if p['source_url'] else p['source_notice']} | {'、'.join(p['related_notices']) or '—'} | {note or '—'} |")
    out += ["", "## turbines.geojson", "", "| 風場 | 風機數 | 來源布告 |", "|---|---|---|"]
    groups = OrderedDict()
    for f in turbines:
        p = f["properties"]
        groups.setdefault(p["farm"], OrderedDict()).setdefault(p["source_notice"], [0, p["source_url"]])[0] += 1
    for farm, notices in groups.items():
        total = sum(v[0] for v in notices.values())
        refs = "、".join(f"[{k}]({v[1]})（{v[0]} 支）" for k, v in notices.items())
        out.append(f"| {farm} | {total} | {refs} |")
    out += ["", "## lanes.geojson", "",
            f"彰化風場航行空間（分道通航制）與報告線，全部取自 [{lanes[0]['properties']['source_notice']}]"
            f"({lanes[0]['properties']['source_url']}) 附錄的〈彰化風場航行空間船舶交通服務指南〉。", ""]
    for f in lanes:
        if f["properties"]["note"]:
            out.append(f"- {f['properties']['name']}：{f['properties']['note']}")
    out += ["", "## 找不到或未採用", ""]
    out += [f"- **{a}**：{b}" for a, b in NOT_FOUND]
    out += ["", "## 原始資料", "",
            "`data/raw/notices/` 是用到的布告 PDF 以 `pdftotext -layout` 轉出的文字，`index.json` 有每份的網頁與 PDF 網址。"
            "", "## 其他來源", "",
            f"- 裝置容量 `capacity_mw`：經濟部能源署〈風力發電單一服務窗口〉離岸頁 {CAPACITY_URL}"
            "（快照 `data/raw/moeaea_offshore_2026-12-09.txt`）。該頁只有已完工風場的容量，施工中風場維持 null。",
            "- 大肚一號範圍：公開的開發計畫文件附圖（TWD97 二度分帶與經緯度兩欄互相吻合），點位存於 `data/raw/public/dadu1_boundary.tsv`。", ""]
    return "\n".join(out)


def fc(features, name):
    return {"type": "FeatureCollection", "name": name, "features": features}


def main():
    farms, turbines = build()
    lanes = build_lanes()
    for fname, data in (("windfarms", farms), ("turbines", turbines), ("lanes", lanes)):
        with open(os.path.join(OUT, f"{fname}.geojson"), "w", encoding="utf-8") as f:
            json.dump(fc(data, fname), f, ensure_ascii=False, indent=1)
        print(f"data/{fname}.geojson: {len(data)} features")
    with open(os.path.join(OUT, "SOURCES.md"), "w", encoding="utf-8") as f:
        f.write(sources_md(farms, turbines, lanes))
    print("data/SOURCES.md")


if __name__ == "__main__":
    main()
