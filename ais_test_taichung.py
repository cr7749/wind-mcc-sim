#!/usr/bin/env python3
"""
台中外海 AIS 覆蓋率測試（Open Waters 匿名串流，免註冊）

用法：
    pip install websockets
    python ais_test_taichung.py              # 預設跑 10 分鐘
    python ais_test_taichung.py --minutes 5

結束後（或中途按 Ctrl+C）會印出統計，並在同一資料夾存下：
    ais_vessels.csv   每艘船最後位置、訊息數、資料來源
    ais_raw.jsonl     收到的原始事件（每行一筆，方便之後檢查）

測試範圍：
    台中外海  北緯 24.00–24.50，東經 119.90–120.60（主要看這個）
    台灣西部  北緯 22.00–25.50，東經 118.50–121.00（對照組，看整體覆蓋）
匿名上限是 100 平方度，這裡合計約 8.75，不會超過。
"""

import argparse
import asyncio
import csv
import json
import signal
import statistics
import sys
import time
from collections import Counter
from datetime import datetime, timezone

try:
    import websockets
except ImportError:
    sys.exit("缺少套件，請先執行：pip install websockets")

URL = "wss://ais.openwaters.io/v1/stream"

TAICHUNG = (24.00, 119.90, 24.50, 120.60)   # minLat, minLon, maxLat, maxLon
WEST_TW = (22.00, 118.50, 25.50, 121.00)


def in_box(lat, lon, box):
    return box[0] <= lat <= box[2] and box[1] <= lon <= box[3]


def parse_time(t):
    """把事件的 time 欄位轉成 epoch 秒；格式不明時回傳 None。"""
    if t is None:
        return None
    if isinstance(t, (int, float)):
        return t / 1000 if t > 1e12 else float(t)
    try:
        s = str(t).replace("Z", "+00:00")
        return datetime.fromisoformat(s).timestamp()
    except ValueError:
        return None


class Stats:
    def __init__(self, start):
        self.start = start
        self.vessels = {}            # mmsi -> dict
        self.msg_types = Counter()
        self.sources = Counter()
        self.delays = []             # 即時訊息的延遲（秒）
        self.total = 0
        self.errors = []

    def add(self, ev, now):
        self.total += 1
        mmsi = ev.get("mmsi")
        lat, lon = ev.get("lat"), ev.get("lon")
        msg = ev.get("message") or {}
        mtype = ev.get("msg_type") or "?"
        src = ev.get("source") or "?"
        self.msg_types[mtype] += 1
        self.sources[src] += 1

        ts = parse_time(ev.get("time"))
        live = ts is not None and ts >= self.start - 5
        if live:
            self.delays.append(max(0.0, now - ts))

        if mmsi is None:
            return
        v = self.vessels.setdefault(mmsi, {
            "mmsi": mmsi, "name": "", "lat": None, "lon": None,
            "sog": None, "cog": None, "msgs": 0, "live_msgs": 0,
            "sources": set(), "last_time": "",
        })
        v["msgs"] += 1
        if live:
            v["live_msgs"] += 1
        v["sources"].add(src)
        if isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
            v["lat"], v["lon"] = lat, lon
        if ev.get("time"):
            v["last_time"] = str(ev["time"])
        name = msg.get("Name") or (msg.get("ReportA") or {}).get("Name")
        if name:
            v["name"] = str(name).strip()
        if "Sog" in msg:
            v["sog"] = msg["Sog"]
        if "Cog" in msg:
            v["cog"] = msg["Cog"]

    def count(self, box, live_only=False):
        n = 0
        for v in self.vessels.values():
            if v["lat"] is None:
                continue
            if live_only and v["live_msgs"] == 0:
                continue
            if in_box(v["lat"], v["lon"], box):
                n += 1
        return n

    def line(self, now):
        el = int(now - self.start)
        return (f"[{el // 60:02d}:{el % 60:02d}] 訊息 {self.total:>6}  |  "
                f"台中外海 {self.count(TAICHUNG)} 艘（即時 {self.count(TAICHUNG, True)}）  |  "
                f"台灣西部 {self.count(WEST_TW)} 艘（即時 {self.count(WEST_TW, True)}）")

    def report(self, now):
        mins = (now - self.start) / 60
        print("\n" + "=" * 64)
        print(f"測試結束，共 {mins:.1f} 分鐘，收到 {self.total} 則事件")
        print("=" * 64)
        for label, box in (("台中外海", TAICHUNG), ("台灣西部", WEST_TW)):
            print(f"{label}：{self.count(box)} 艘"
                  f"（其中 {self.count(box, True)} 艘在測試期間有即時訊息，"
                  f"其餘只有開頭的快照）")
        if self.delays:
            print(f"即時訊息延遲：中位數 {statistics.median(self.delays):.1f} 秒，"
                  f"最大 {max(self.delays):.0f} 秒")
        print("資料來源：", dict(self.sources.most_common()))
        print("訊息類型：", dict(self.msg_types.most_common(8)))
        if self.errors:
            print("伺服器錯誤：", self.errors)

        tc_live = self.count(TAICHUNG, True)
        print("\n判讀：")
        if self.total == 0:
            print("  完全沒收到資料。可能是連線被擋，或這一帶目前沒有任何接收站。")
        elif tc_live == 0:
            print("  台中外海沒有即時船點，免費串流在這裡不堪用，建議自架接收器。")
        elif tc_live < 15:
            print("  台中外海有零星船點，但遠少於實際交通量（這一帶平常隨時有數十艘），"
                  "只能當參考，正式用建議自架接收器。")
        else:
            print("  台中外海有相當數量的即時船點，可以先拿 Open Waters 當網站的 AIS 來源。")

    def save(self):
        with open("ais_vessels.csv", "w", newline="", encoding="utf-8-sig") as f:
            w = csv.writer(f)
            w.writerow(["mmsi", "name", "lat", "lon", "sog", "cog", "msgs",
                        "live_msgs", "in_taichung", "sources", "last_time"])
            for v in sorted(self.vessels.values(), key=lambda x: -x["msgs"]):
                inside = v["lat"] is not None and in_box(v["lat"], v["lon"], TAICHUNG)
                w.writerow([v["mmsi"], v["name"], v["lat"], v["lon"], v["sog"],
                            v["cog"], v["msgs"], v["live_msgs"], inside,
                            "|".join(sorted(v["sources"])), v["last_time"]])
        print("\n已存檔：ais_vessels.csv、ais_raw.jsonl")


async def run(minutes):
    start = time.time()
    stats = Stats(start)
    deadline = start + minutes * 60
    sub = {
        "type": "subscribe",
        "bbox": [list(WEST_TW)],   # 台中範圍包含在內，事後再分開統計
        "snapshot": True,
    }
    print(f"連線 {URL}，測試 {minutes} 分鐘（Ctrl+C 可提前結束）")
    raw = open("ais_raw.jsonl", "w", encoding="utf-8")
    last_print = 0.0
    try:
        async with websockets.connect(URL, max_size=2**22,
                                      open_timeout=20, ping_interval=20) as ws:
            await ws.send(json.dumps(sub))
            print("已送出訂閱，等待資料…\n")
            while True:
                now = time.time()
                if now >= deadline:
                    break
                try:
                    frame = await asyncio.wait_for(ws.recv(), timeout=min(5, deadline - now))
                except asyncio.TimeoutError:
                    frame = None
                now = time.time()
                if frame:
                    try:
                        data = json.loads(frame)
                    except json.JSONDecodeError:
                        continue
                    t = data.get("type")
                    if t == "event":
                        raw.write(json.dumps(data, ensure_ascii=False) + "\n")
                        stats.add(data, now)
                    elif t == "error" or "error" in data:
                        msg = data.get("message") or data.get("error") or data
                        stats.errors.append(msg)
                        print("伺服器回報錯誤：", msg)
                if now - last_print >= 15:
                    print(stats.line(now))
                    last_print = now
    except (OSError, websockets.exceptions.WebSocketException) as e:
        print(f"\n連線中斷：{e}")
    finally:
        raw.close()
        stats.report(time.time())
        stats.save()


def main():
    ap = argparse.ArgumentParser(description="台中外海 AIS 覆蓋率測試")
    ap.add_argument("--minutes", type=float, default=10, help="測試幾分鐘（預設 10）")
    args = ap.parse_args()
    task = None
    loop = asyncio.new_event_loop()
    try:
        task = loop.create_task(run(args.minutes))
        try:
            loop.add_signal_handler(signal.SIGINT, task.cancel)
        except (NotImplementedError, RuntimeError):
            pass  # Windows：Ctrl+C 走 KeyboardInterrupt
        loop.run_until_complete(task)
    except (KeyboardInterrupt, asyncio.CancelledError):
        if task and not task.done():
            task.cancel()
            try:
                loop.run_until_complete(task)
            except (asyncio.CancelledError, KeyboardInterrupt):
                pass
    finally:
        loop.close()


if __name__ == "__main__":
    main()
