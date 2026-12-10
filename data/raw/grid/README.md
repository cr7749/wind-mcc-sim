# 併網點、共同廊道、風機機型（原始資料）

`tools/build_grid.py` 讀這個資料夾，產生 `data/grid.geojson` 與 `data/power.json`。

| 檔案 | 內容 | 來源 |
|---|---|---|
| `taipower_grid_points_2026-12-08.csv` | 各縣市併網點、電壓、WGS84 座標、2030–2035／2036–2039 年可用容量（MW） | 使用者提供的 Excel〈261208_台電併網點與併網量〉第 1 頁，原樣轉成 CSV。**`WGS84_X` 是緯度、`WGS84_Y` 是經度**（欄名填反），build_grid.py 會對調 |
| `taipower_corridors_2026-12-08.csv` | 共同廊道 → 併網點的對應、彩虹橋可用量（實際／台電規劃） | 同一個 Excel 第 2 頁；備註：每座彩虹橋約可上岸 500–600 MW |
| `farm_power.json` | 各風場的機型與數量、台電即時發電量的機組名稱、併網點與判斷依據；各機型規格與出處 | 人工整理（2026-12-10 查證），出處逐項寫在檔案裡 |
| `corridors_gps.csv`（還沒有） | 共同廊道的邊界點位 | 台電〈離岸風力區塊開發共同廊道 GPS 點位座標〉PDF（台電網站 `/upload/6643/`） |

## 匯入共同廊道 GPS

台電的 PDF 每條廊道有一張點位表（TWD97 二度分帶與經緯度對照）。把經緯度整理成下面的格式存成 `corridors_gps.csv`，依序排列邊界點（順時針或逆時針都可以，不用重複第一點），然後執行 `python3 tools/build_grid.py`：

```
corridor,zone,seq,lon,lat
竹南廊道,2區,1,120.xxxxxx,24.xxxxxx
竹南廊道,2區,2,120.xxxxxx,24.xxxxxx
```

`zone` 沒有分區就留空。地圖的「共同廊道（規劃）」圖層就會顯示。

## 併網點判斷依據（`grid_basis`）

- `official`：有官方文件寫明（海能→營盤變電所：海能官網；渢妙一期→中清變電所：台中市政府公開展覽的海岸利用管理說明書）。
- `landing`：輸出海纜或海纜廊道的上岸端，最近的表列併網點在 2 km 內。
- `estimate`：推估、未查證。
