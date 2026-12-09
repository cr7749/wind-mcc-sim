#!/usr/bin/env python3
"""風場衛星影像：每座運轉中／施工中風場挑最近幾張 Sentinel-2 影像，裁成地圖疊圖用的灰階 JPEG。

來源：Element84 Earth Search（STAC，免金鑰）的 sentinel-2-l2a；影像是 AWS 公開資料 sentinel-cogs 的 COG，
只讀風場範圍那一小塊。授權：Copernicus Sentinel data（免費開放，需標示）。

挑圖不用 L2A 內附的雲分類（SCL 在海上常漏判碎雲），改看「風機位置上看不看得到亮點」：
  - 每支風機位置附近 5×5 像素的最亮值，和周圍 31×31 像素的中位數比對比；
  - 用隨機背景點量雜訊（雲、反光）當門檻；
  - 「看得到的比例」只算曾經在任何一張被看到過的風機（施工中還沒立起來的不算）。
沒有風機點位的風場（彰芳、西島）借用同一次過境、最近一座有風機點位的風場的分數。

用法：python tools/build_sat.py --cache .sat-cache --out public/sat
  --cache 存每次過境的分數與裁好的圖（GitHub Actions 用 actions/cache 保存），下次只處理新拍的影像。
  --out   輸出 index.json 與選中的圖（網站讀 sat/index.json）。
"""
import argparse
import concurrent.futures as cf
import datetime as dt
import json
import math
import os
import shutil
import sys
import urllib.request

os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("GDAL_HTTP_MAX_RETRY", "3")
os.environ.setdefault("GDAL_HTTP_RETRY_DELAY", "2")
os.environ.setdefault("CPL_VSIL_CURL_ALLOWED_EXTENSIONS", ".tif")
if os.environ.get("CURL_CA_BUNDLE") is None and os.environ.get("SSL_CERT_FILE"):
    os.environ["CURL_CA_BUNDLE"] = os.environ["SSL_CERT_FILE"]

import numpy as np  # noqa: E402
import rasterio  # noqa: E402
import warnings  # noqa: E402
warnings.filterwarnings("ignore", category=rasterio.errors.NotGeoreferencedWarning)
from PIL import Image  # noqa: E402
from rasterio.transform import from_bounds  # noqa: E402
from rasterio.warp import Resampling, reproject, transform as wtrans, transform_bounds  # noqa: E402
from rasterio.windows import from_bounds as win_from_bounds  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STAC = "https://earth-search.aws.element84.com/v1/search"
STATUSES = ("運轉中", "施工中")
MARGIN_KM = 1.5          # 風場範圍外多裁的距離
RES = 10                 # 輸出解析度（公尺，Web Mercator 網格）
MAX_PX = 2600            # 輸出圖長邊上限
KEEP = 3                 # 每座風場保留幾張
MAX_NEW_PER_FARM = 25    # 每次執行每座風場最多處理幾次新的過境
MAX_NODATA = 0.15        # 風場範圍有超過這個比例沒資料（圖幅邊緣）就不用
CLEAR = dict(visible=0.95, clutter=3.0, cloud=0.008, haze_dn=80)
USABLE = 0.6
# 雲：比當天海面（中位數）亮 25 以上的面積。實測（真彩色 TCI 0～255）：
#   乾淨 ≤ 0.12%、太陽反光的日子約 0.5%、零星積雲 1.5%～9%；整片薄雲時海面中位數 > 80（晴天約 13～56）
CLOUD_ABOVE = 25
MIN_RANGE = 60           # 灰階拉伸的最小亮度範圍，避免很乾淨的海面把雜訊放大成「碎雲」
LAND = (4, 5)            # SCL 的植被、裸地：只拿來遮掉陸地（SCL 在海上判雲不可靠，但分陸地和水沒問題）
GAMMA = 0.6              # 提亮暗的海面，疊在深色底圖上才看得清楚
VERSION = 5              # 計分或裁圖方式改了就加 1，快取全部重算

MERC = "EPSG:3857"


def log(*a):
    print(*a, flush=True)


# ---------------------------------------------------------------- 風場與風機
def load_farms():
    farms = json.load(open(os.path.join(ROOT, "data", "windfarms.geojson"), encoding="utf-8"))["features"]
    tbs = json.load(open(os.path.join(ROOT, "data", "turbines.geojson"), encoding="utf-8"))["features"]
    out = []
    for f in farms:
        p = f["properties"]
        if p["status"] not in STATUSES:
            continue
        xs, ys = [], []

        def walk(a):
            if isinstance(a[0], (int, float)):
                xs.append(a[0]); ys.append(a[1])
            else:
                for b in a:
                    walk(b)
        walk(f["geometry"]["coordinates"])
        lat_c = (min(ys) + max(ys)) / 2
        dlat = MARGIN_KM / 110.57
        dlon = MARGIN_KM / (111.32 * math.cos(math.radians(lat_c)))
        lon0, lat0, lon1, lat1 = min(xs) - dlon, min(ys) - dlat, max(xs) + dlon, max(ys) + dlat
        # 對齊 10 m 網格，同一座風場每張圖的範圍和大小都一樣
        (x0, x1), (y0, y1) = wtrans("EPSG:4326", MERC, [lon0, lon1], [lat0, lat1])
        x0, y0 = math.floor(x0 / RES) * RES, math.floor(y0 / RES) * RES
        x1, y1 = math.ceil(x1 / RES) * RES, math.ceil(y1 / RES) * RES
        W, H = int((x1 - x0) / RES), int((y1 - y0) / RES)
        (lo0, lo1), (la0, la1) = wtrans(MERC, "EPSG:4326", [x0, x1], [y0, y1])
        turb = sorted(((t["properties"]["id"], t["geometry"]["coordinates"]) for t in tbs
                       if t["properties"]["farm"] == p["name"]), key=lambda x: x[0])
        out.append({
            "id": p["id"], "name": p["name"], "status": p["status"],
            "bbox": [lo0, la0, lo1, la1], "merc": [x0, y0, x1, y1], "W": W, "H": H,
            "center": [(lo0 + lo1) / 2, (la0 + la1) / 2], "turbines": turb,
            # MapLibre image source 的四角：左上、右上、右下、左下
            "coords": [[round(lo0, 7), round(la1, 7)], [round(lo1, 7), round(la1, 7)],
                       [round(lo1, 7), round(la0, 7)], [round(lo0, 7), round(la0, 7)]],
        })
    return out


# ---------------------------------------------------------------- STAC
def http_json(url, body=None):
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json", "User-Agent": "wind-mcc-sim/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def search(bbox, days):
    end = dt.datetime.now(dt.timezone.utc)
    start = end - dt.timedelta(days=days)
    body = {"collections": ["sentinel-2-l2a"], "bbox": bbox, "limit": 200,
            "datetime": f"{start:%Y-%m-%dT%H:%M:%SZ}/{end:%Y-%m-%dT%H:%M:%SZ}"}
    items, url, page = [], STAC, 0
    while url and page < 20:
        d = http_json(url, body)
        items += d.get("features", [])
        nxt = next((l for l in d.get("links", []) if l.get("rel") == "next"), None)
        if not nxt:
            break
        url = nxt["href"]
        if nxt.get("method", "GET").upper() == "POST":
            body = {**body, **nxt.get("body", {})}
        else:
            body = None
        page += 1
    return items


def passes(items):
    """同一顆衛星同一天的各圖幅合成一次過境；同一圖幅重複時取處理序號較大的。"""
    out = {}
    for it in items:
        p = it["properties"]
        if "visual" not in it.get("assets", {}):
            continue
        key = f"{p['datetime'][:10].replace('-', '')}_{p.get('platform', it['id'][:3]).upper().replace('SENTINEL-', 'S')}"
        g = out.setdefault(key, {"key": key, "datetime": p["datetime"], "tiles": {}})
        tile = p.get("s2:mgrs_tile") or it["id"].split("_")[1]
        old = g["tiles"].get(tile)
        if old is None or it["id"] > old["id"]:
            g["tiles"][tile] = {"id": it["id"], "href": it["assets"]["visual"]["href"], "bbox": it.get("bbox"),
                                "scl": it["assets"].get("scl", {}).get("href")}
        g["datetime"] = min(g["datetime"], p["datetime"])
    return out


def overlaps(a, b):
    return not (a[2] < b[0] or b[2] < a[0] or a[3] < b[1] or b[3] < a[1])


# ---------------------------------------------------------------- 裁圖與計分
def mosaic(farm, tiles):
    x0, y0, x1, y1 = farm["merc"]
    W, H = farm["W"], farm["H"]
    T = from_bounds(x0, y0, x1, y1, W, H)
    dst = np.zeros((3, H, W), np.uint8)
    pad = 0.01
    bb = [farm["bbox"][0] - pad, farm["bbox"][1] - pad, farm["bbox"][2] + pad, farm["bbox"][3] + pad]
    used = []
    tiles = [t for t in tiles if not t["bbox"] or overlaps(t["bbox"], bb)]
    # 一張圖幅就蓋滿整個範圍時只用那張（不同圖幅亮度略有差異，拼接處會看到接縫）
    full = [t for t in tiles if t["bbox"] and t["bbox"][0] <= bb[0] and t["bbox"][1] <= bb[1]
            and t["bbox"][2] >= bb[2] and t["bbox"][3] >= bb[3]]
    for t in full:
        d, land, u = mosaic_tiles([t], dst.shape, T, bb)
        if (d.sum(0) > 0).mean() > 0.995:
            return d, land, T, u
    d, land, u = mosaic_tiles(tiles, dst.shape, T, bb)
    return d, land, T, u


def mosaic_tiles(tiles, shape, T, bb):
    dst = np.zeros(shape, np.uint8)
    land = np.zeros(shape[1:], bool)
    used = []
    for t in tiles:
        with rasterio.open(t["href"]) as ds:
            w = win_from_bounds(*transform_bounds("EPSG:4326", ds.crs, *bb), transform=ds.transform)
            w = w.round_offsets().round_lengths()
            src = ds.read(window=w, boundless=True, fill_value=0)
            st = ds.window_transform(w)
            tmp = np.zeros_like(dst)
            for b in range(3):
                reproject(src[b], tmp[b], src_transform=st, src_crs=ds.crs, dst_transform=T, dst_crs=MERC,
                          resampling=Resampling.bilinear, src_nodata=0, dst_nodata=0)
        m = (dst.sum(0) == 0) & (tmp.sum(0) > 0)
        if m.any():
            dst[:, m] = tmp[:, m]
            used.append(t["id"])
            if t.get("scl"):
                with rasterio.open(t["scl"]) as ds:
                    w = win_from_bounds(*transform_bounds("EPSG:4326", ds.crs, *bb), transform=ds.transform)
                    w = w.round_offsets().round_lengths()
                    src = ds.read(1, window=w, boundless=True, fill_value=0)
                    sc = np.zeros(shape[1:], np.uint8)
                    reproject(src, sc, src_transform=ds.window_transform(w), src_crs=ds.crs, dst_transform=T,
                              dst_crs=MERC, resampling=Resampling.nearest, src_nodata=0, dst_nodata=0)
                land[m] = np.isin(sc[m], LAND)
    return dst, land, used


def score(farm, gray, valid, T, sea):
    rng = np.random.default_rng(0)
    H, W = gray.shape

    def contrast(c, r):
        c, r = int(round(c)), int(round(r))
        if not (15 <= c < W - 15 and 15 <= r < H - 15):
            return None
        if not valid[r - 15:r + 16, c - 15:c + 16].all():
            return None
        bg = gray[r - 15:r + 16, c - 15:c + 16]
        return float((gray[r - 2:r + 3, c - 2:c + 3].max() - np.median(bg)) / (bg.std() + 1))

    ys, xs = np.nonzero(sea[15:H - 15, 15:W - 15])
    pick = rng.choice(len(xs), size=min(400, len(xs)), replace=False) if len(xs) else []
    rnd = [contrast(xs[i] + 15, ys[i] + 15) for i in pick]
    rnd = [v for v in rnd if v is not None]
    clutter = float(np.percentile(rnd, 99)) if len(rnd) > 50 else None
    seen = {}
    if farm["turbines"] and clutter is not None:
        thr = max(clutter, 3.0)
        lons = [c[0] for _, c in farm["turbines"]]
        lats = [c[1] for _, c in farm["turbines"]]
        xs, ys = wtrans("EPSG:4326", MERC, lons, lats)
        for (tid, _), x, y in zip(farm["turbines"], xs, ys):
            c, r = ~T * (x, y)
            v = contrast(c, r)
            if v is not None:
                seen[tid] = v > thr
    return clutter, seen


def to_jpeg(dst, valid, sea, path):
    gray = dst.astype(np.float32).mean(0)
    v = gray[sea]  # 依海面拉伸，陸地亮就讓它飽和
    lo, hi = np.percentile(v, 0.5), np.percentile(v, 99.8)
    hi = max(hi, lo + MIN_RANGE)
    img = np.clip((gray - lo) / max(hi - lo, 1), 0, 1) ** GAMMA * 255
    img[~valid] = 0
    im = Image.fromarray(img.astype(np.uint8), "L")
    if max(im.size) > MAX_PX:
        k = MAX_PX / max(im.size)
        im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    im.save(path, quality=80, optimize=True, progressive=True)


def process(farm, ps, img_dir):
    dst, land, T, used = mosaic(farm, list(ps["tiles"].values()))
    valid = dst.sum(0) > 0
    sea = valid & ~land
    nodata = 1 - float(valid.mean())
    rec = {"v": VERSION, "key": ps["key"], "datetime": ps["datetime"], "scenes": used, "nodata": round(nodata, 3)}
    if nodata > MAX_NODATA or not used:
        rec["skip"] = "nodata"
        return rec
    gray = dst.astype(np.float32).mean(0)
    if sea.mean() < 0.3:
        sea = valid
    clutter, seen = score(farm, gray, valid, T, sea)
    med = float(np.median(gray[sea]))
    rec.update(clutter=None if clutter is None else round(clutter, 2), seen=seen, bright=round(med, 1),
               cloud=round(float((gray[sea] > med + CLOUD_ABOVE).mean()), 4), land=round(float(land[valid].mean()), 3))
    fn = f"{farm['id']}_{ps['key']}.jpg"
    to_jpeg(dst, valid, sea, os.path.join(img_dir, fn))
    rec["file"] = fn
    return rec


# ---------------------------------------------------------------- 分級與挑選
def grade(farm, rec, history, neighbor):
    """回傳 (quality, visible)。
    visible：看得到的風機比例，只算曾在任何一張被看到過的風機（施工中還沒立起來的不算）。
    清晰＝風機幾乎全看得到、背景雜訊低、幾乎沒有雲（比海面亮 CLOUD_ABOVE 以上的面積 ≤ 0.8%）、也不是整片薄雲；
    薄雲時風機仍看得到，但只算「部分雲」。沒有風機點位的風場用鄰近風場同一次過境的 visible，雲量用自己的。"""
    if rec.get("skip"):
        return "skip", None
    if farm["turbines"]:
        ref = {tid for r in history if not r.get("skip") for tid, ok in (r.get("seen") or {}).items() if ok}
        pts = [ok for tid, ok in (rec.get("seen") or {}).items() if tid in ref]
        if len(ref) < 5 or len(pts) < 5:
            return "unknown", None
        vis = sum(pts) / len(pts)
    else:
        if not neighbor or neighbor[1] is None:
            return "unknown", None
        vis = neighbor[1]
    c = rec.get("clutter") if rec.get("clutter") is not None else 99
    cloud = rec.get("cloud", 1)
    if vis >= CLEAR["visible"] and c <= CLEAR["clutter"] and cloud <= CLEAR["cloud"] \
            and rec.get("bright", 999) <= CLEAR["haze_dn"]:
        q = "clear"
    elif vis >= USABLE:
        q = "partial"
    else:
        q = "cloudy"
    return q, round(vis, 3)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=os.path.join(ROOT, ".sat-cache"))
    ap.add_argument("--out", default=os.path.join(ROOT, "public", "sat"))
    ap.add_argument("--days", type=int, default=120)
    ap.add_argument("--workers", type=int, default=6)
    a = ap.parse_args()

    farms = load_farms()
    img_dir = os.path.join(a.cache, "img")
    os.makedirs(img_dir, exist_ok=True)
    rec_path = os.path.join(a.cache, "records.json")
    records = json.load(open(rec_path)) if os.path.exists(rec_path) else {}
    records = {fid: {k: r for k, r in rs.items() if r.get("v") == VERSION} for fid, rs in records.items()}

    try:
        allbb = [min(f["bbox"][0] for f in farms), min(f["bbox"][1] for f in farms),
                 max(f["bbox"][2] for f in farms), max(f["bbox"][3] for f in farms)]
        items = search(allbb, a.days)
        groups = passes(items)
        log(f"STAC：{len(items)} 景、{len(groups)} 次過境（近 {a.days} 天）")
    except Exception as e:  # 網路問題時沿用快取，網站照樣有圖
        log(f"STAC 查詢失敗，沿用快取：{e}")
        groups = {}

    def todo_for(farm):
        rs = records.setdefault(farm["id"], {})
        cand = sorted((g for g in groups.values()
                       if any(t["bbox"] is None or overlaps(t["bbox"], farm["bbox"]) for t in g["tiles"].values())),
                      key=lambda g: g["key"], reverse=True)
        return [g for g in cand if g["key"] not in rs]

    def run_farm(farm):
        rs = records[farm["id"]]
        done = 0
        for g in todo_for(farm):
            hist = list(rs.values())
            graded = [grade(farm, r, hist, None)[0] for r in hist]
            newest_cached = max((k for k, r in rs.items() if not r.get("skip")), default="")
            # 已有清晰的圖、也湊滿 KEEP 張可用的，而且這次過境比快取裡的都舊，就不用再往回找
            if farm["turbines"] and "clear" in graded and sum(q in ("clear", "partial") for q in graded) >= KEEP \
                    and g["key"] < newest_cached:
                break
            if done >= MAX_NEW_PER_FARM:
                break
            try:
                rs[g["key"]] = process(farm, g, img_dir)
                done += 1
                r = rs[g["key"]]
                log(f"  {farm['name']} {g['key']}：" + (r.get("skip") or f"雜訊 {r.get('clutter')}，"
                                                        f"看到 {sum((r.get('seen') or {}).values())}/{len(r.get('seen') or {})} 支"))
            except Exception as e:
                log(f"  {farm['name']} {g['key']} 失敗：{e}")
        return done

    with_t = [f for f in farms if f["turbines"]]
    without = [f for f in farms if not f["turbines"]]
    for f in farms:
        records.setdefault(f["id"], {})
    if groups:
        with cf.ThreadPoolExecutor(a.workers) as ex:
            list(ex.map(run_farm, with_t))
        # 沒有風機點位的風場：處理鄰近風場處理過的同幾次過境
        for f in without:
            nb = min(with_t, key=lambda g: math.dist(g["center"], f["center"]))
            want = set(records[nb["id"]]) - set(records[f["id"]])
            for g in sorted((groups[k] for k in want if k in groups), key=lambda g: g["key"], reverse=True)[:MAX_NEW_PER_FARM]:
                try:
                    records[f["id"]][g["key"]] = process(f, g, img_dir)
                except Exception as e:
                    log(f"  {f['name']} {g['key']} 失敗：{e}")

    # 分級、挑選、輸出
    os.makedirs(a.out, exist_ok=True)
    for old in os.listdir(a.out):
        if old.endswith(".jpg"):
            os.remove(os.path.join(a.out, old))
    index = {"generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
             "source": "Sentinel-2 L2A（Element84 Earth Search／AWS 公開資料 sentinel-cogs）",
             "attribution": f"Contains modified Copernicus Sentinel data {dt.date.today().year}",
             "method": "依風機位置上看不看得到亮點、背景雜訊與雲的面積分級：clear＝清晰、partial＝部分有雲（含薄雲）或反光",
             "farms": {}}
    keep_files = set()
    grades = {}
    for f in with_t + without:
        rs = records[f["id"]]
        hist = list(rs.values())
        nb = None if f["turbines"] else min(with_t, key=lambda g: math.dist(g["center"], f["center"]))
        g = {}
        for k, r in rs.items():
            nbq = grades.get(nb["id"], {}).get(k) if nb else None
            g[k] = grade(f, r, hist, nbq)
        grades[f["id"]] = g
        usable = sorted((k for k, (q, _) in g.items() if q in ("clear", "partial") and rs[k].get("file")
                         and os.path.exists(os.path.join(img_dir, rs[k]["file"]))), reverse=True)
        sel = usable[:KEEP]
        clear = [k for k in usable if g[k][0] == "clear"]
        if clear and clear[0] not in sel:
            sel = sel[:KEEP - 1] + [clear[0]]
        sel = sorted(sel, reverse=True)
        if not sel:
            continue
        imgs = []
        for k in sel:
            r = rs[k]
            shutil.copy(os.path.join(img_dir, r["file"]), os.path.join(a.out, r["file"]))
            keep_files.add(r["file"])
            q, vis = g[k]
            imgs.append({"key": k, "time": r["datetime"], "file": f"sat/{r['file']}", "quality": q,
                         "visible": vis, "cloud": r.get("cloud"), "clutter": r.get("clutter"), "scenes": r["scenes"]})
        default = next((i for i, im in enumerate(imgs) if im["quality"] == "clear"), 0)
        index["farms"][f["id"]] = {"name": f["name"], "coords": f["coords"], "default": default, "images": imgs,
                                   "scored_by": None if f["turbines"] else nb["name"]}
        log(f"{f['name']}：" + "、".join(f"{im['key']}({im['quality']})" for im in imgs))
    json.dump(index, open(os.path.join(a.out, "index.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)

    # 快取只留選中的圖（分數全部留著，下次不重算）
    for fn in os.listdir(img_dir):
        if fn not in keep_files:
            os.remove(os.path.join(img_dir, fn))
    for rs in records.values():
        for r in rs.values():
            if r.get("file") and r["file"] not in keep_files:
                r["file"] = None
    json.dump(records, open(rec_path, "w"), ensure_ascii=False)
    log(f"輸出 {len(index['farms'])} 座風場、{len(keep_files)} 張圖 → {a.out}")


if __name__ == "__main__":
    sys.exit(main())
