# 資料來源（由 tools/build_geojson.py 產生，請勿手動修改）

所有座標都來自海軍大氣海洋局「航船布告」（WGS84，公開資訊），網頁：https://navy.mnd.gov.tw/AboutUs/Partner_List.aspx?ID=30197

`precision`：`boundary`＝官方範圍點位、`turbines`＝由逐支風機座標推得、`approximate`＝推估（目前沒有）。
`boundary_kind`：`farm_boundary`＝完工布告的風場範圍、`construction_area`＝施工範圍（可能含海纜廊道）、`turbine_hull`＝官方風機座標的外框、`planned_area`＝開發計畫的規劃範圍。

## windfarms.geojson

| 風場 | 狀態 | 容量 MW | 範圍類型 | 來源布告 | 相關布告 | 說明 |
|---|---|---|---|---|---|---|
| 海洋示範（Formosa 1） | 運轉中 | 128 | turbine_hull | [108 年第 62 號航船布告](https://navy.mnd.gov.tw/Files/Others/19-62(%E6%B0%91).pdf) | — | 布告沒有風場範圍點位；多邊形是 22 支官方風機座標的凸包（外框），不是官方範圍。 |
| 台電離岸風力第一期（Taipower Offshore Wind Phase 1） | 運轉中 | 109.2 | farm_boundary | [111 年第 199 號航船布告](https://navy.mnd.gov.tw/Files/Others/22-199(%E6%B0%91).pdf) | 109 年第 45(暫) 號航船布告 | 風機座標取自 109 年第 45(暫) 號布告（台電海域風電施工處函）公告的 21 座風機安裝位置。 |
| 海能（Formosa 2） | 運轉中 | 376 | construction_area | [109 年第 65(暫) 號航船布告](https://navy.mnd.gov.tw/Files/Others/20-65(%E6%B0%91).pdf) | 110 年第 29(暫) 號航船布告 | 布告標題只寫「臺灣西部海域－海上工程」、附件為「風機安裝作業」範圍，沒寫風場名稱。苗栗外海的離岸風場只有海洋示範與海能；海洋示範的 22 座風機已在 108 年第 62 號布告公告完工，而本布告是 109 年 9 月起的風機安裝範圍，時間與能源署公布的海能（2023 年完工、47 座）相符，據此對應為海能。範圍為施工範圍（與海洋示範的風機外框不重疊）。 能源署風力發電單一服務窗口：2023 年完工、47 座。 |
| 大彰化東南及西南（第一階段）（Greater Changhua 1 & 2a） | 運轉中 | 900 | farm_boundary | [113 年第 145 號航船布告](https://navy.mnd.gov.tw/Files/Others/24-145(%E6%B0%91).pdf) | — | 布告以單一範圍公告大彰化東南（75 座）與西南一階（36 座）。 |
| 大彰化西南及西北（Greater Changhua 2a/2b & 4） | 運轉中 | — | farm_boundary | [115 年第 199 號航船布告](https://navy.mnd.gov.tw/Files/Others/26-199(%E6%B0%91-%E5%90%AB%E9%99%84%E4%BB%B6).pdf) | 114 年第 5(暫) 號航船布告 | 115 年第 199 號完工布告的風場範圍，涵蓋整個西南（一、二階）與西北，因此與 113 年第 145 號的「東南及西南一階」範圍在西南一階部分重疊（官方資料本身如此）。施工期間 114 年第 5(暫) 號布告曾分別公告西南二階與西北的施工範圍。布告只列出西北 42 座風機座標，西南二階風機未列。 |
| 中能（Zhong Neng） | 運轉中 | 294.5 | farm_boundary | [114 年第 68 號航船布告](https://navy.mnd.gov.tw/Files/Others/25-68(%E6%B0%91).pdf) | — | — |
| 允能（Yunneng） | 運轉中 | 640 | farm_boundary | [114 年第 101 號航船布告](https://navy.mnd.gov.tw/Files/Others/25-101%20(%E6%B0%91).pdf) | — | — |
| 彰芳西島（Changfang & Xidao） | 運轉中 | 595.2 | construction_area | [110 年第 97(暫) 號航船布告](https://navy.mnd.gov.tw/Files/Others/21-97(%E6%B0%91).pdf) | 113 年第 4(暫) 號航船布告 | 範圍是施工範圍，包含延伸到彰化海岸的海纜廊道，不是風場本體範圍。同一份布告的浮標命名為「彰芳」「西島」，據此對應風場名稱。 航船布告只到 113 年第 4(暫) 號（施工展延至 113-06-30），沒有完工布告；能源署風力發電單一服務窗口：2024 年完工、62 座（彰芳 57＋西島 5）。 |
| 海龍二號（Hai Long 2） | 運轉中 | — | farm_boundary | [115 年第 102 號航船布告](https://navy.mnd.gov.tw/Files/Others/26-102(%E6%B0%91-%E5%90%AB%E9%99%84%E4%BB%B6).pdf) | 115 年第 122 號航船布告、115 年第 137 號航船布告、115 年第 156 號航船布告、115 年第 198 號航船布告 | 115 年第 102 號公告風場完工，之後仍陸續公告新增風機（至 115 年第 198 號）。 |
| 海龍三號（Hai Long 3） | 施工中 | — | construction_area | [113 年第 34(暫) 號航船布告](https://navy.mnd.gov.tw/Files/Others/24-34(%E6%B0%91).pdf) | 114 年第 189(暫) 號航船布告、115 年第 47(暫) 號航船布告 | 施工期依 115 年第 47(暫) 號布告展延至 115-12-31。 |
| 台電離岸風力第二期（Taipower Offshore Wind Phase 2） | 施工中 | — | construction_area | [115 年第 61(暫) 號航船布告](https://navy.mnd.gov.tw/Files/Others/26-61(%E6%B0%91-%E5%90%AB%E9%99%84%E4%BB%B6).pdf) | 113 年第 68(暫) 號航船布告、114 年第 30(暫) 號航船布告、115 年第 104(暫) 號航船布告 | 範圍依 115 年第 61(暫) 號更新；工期依 115 年第 104(暫) 號展延至 115-12-31。 |
| 渢妙一期（Fengmiao 1） | 施工中 | — | construction_area | [115 年第 24(暫) 號航船布告](https://navy.mnd.gov.tw/Files/Others/26-24(%E6%B0%91-%E5%90%AB%E9%99%84%E4%BB%B6).pdf) | 115 年第 11(暫) 號航船布告、115 年第 57(暫) 號航船布告、115 年第 127(暫) 號航船布告 | 布告標題只寫「臺灣西部海域－海上工程」；同一份布告佈放的浮標命名為 FEM1（渢妙第一期），115 年第 11 號布告的「渢妙第一期」虛擬浮標也落在此範圍邊上，據此對應。 工期依 115 年第 127(暫) 號展延至 116-03-31。 |
| 大肚一號（Dadu 1） | 規劃中 | — | planned_area | 大肚一號開發計畫公開文件附圖 | — | 開發計畫附圖的「本計畫風場」範圍 4 點；圖註說明第二階段初審時可能依實際設計調整。 |

## turbines.geojson

| 風場 | 風機數 | 來源布告 |
|---|---|---|
| 海洋示範 | 22 | [108 年第 62 號航船布告](https://navy.mnd.gov.tw/Files/Others/19-62(%E6%B0%91).pdf)（22 支） |
| 台電離岸風力第一期 | 21 | [109 年第 45(暫) 號航船布告](https://navy.mnd.gov.tw/Files/Others/20-45(%E6%B0%91).pdf)（21 支） |
| 大彰化東南 | 75 | [113 年第 145 號航船布告](https://navy.mnd.gov.tw/Files/Others/24-145(%E6%B0%91).pdf)（75 支） |
| 大彰化西南（第一階段） | 36 | [113 年第 145 號航船布告](https://navy.mnd.gov.tw/Files/Others/24-145(%E6%B0%91).pdf)（36 支） |
| 大彰化西北 | 42 | [115 年第 199 號航船布告](https://navy.mnd.gov.tw/Files/Others/26-199(%E6%B0%91-%E5%90%AB%E9%99%84%E4%BB%B6).pdf)（42 支） |
| 中能 | 31 | [114 年第 68 號航船布告](https://navy.mnd.gov.tw/Files/Others/25-68(%E6%B0%91).pdf)（31 支） |
| 允能 | 80 | [114 年第 101 號航船布告](https://navy.mnd.gov.tw/Files/Others/25-101%20(%E6%B0%91).pdf)（80 支） |
| 海龍二號 | 37 | [115 年第 102 號航船布告](https://navy.mnd.gov.tw/Files/Others/26-102(%E6%B0%91-%E5%90%AB%E9%99%84%E4%BB%B6).pdf)（5 支）、[115 年第 122 號航船布告](https://navy.mnd.gov.tw/Files/Others/26-122(%E6%B0%91).pdf)（5 支）、[115 年第 137 號航船布告](https://navy.mnd.gov.tw/Files/Others/26-137(%E6%B0%91).pdf)（5 支）、[115 年第 156 號航船布告](https://navy.mnd.gov.tw/Files/Others/26-156(%E6%B0%91).pdf)（6 支）、[115 年第 198 號航船布告](https://navy.mnd.gov.tw/Files/Others/26-198(%E6%B0%91-%E5%90%AB%E9%99%84%E4%BB%B6).pdf)（16 支） |

## lanes.geojson

彰化風場航行空間（分道通航制）與報告線，全部取自 [114 年第 142 號航船布告](https://navy.mnd.gov.tw/Files/Others/25-142(%E6%B0%91).pdf) 附錄的〈彰化風場航行空間船舶交通服務指南〉。

- 分隔區：指南只列出 (2)(8)(3) 三點；補上南向巷道東界的 (9) 以閉合分隔區（同一份指南的共用點位）。
- 西側緩衝區：指南只列出 (4)(15)(11) 三點；補上南向巷道西界的 (10) 以閉合緩衝區（同一份指南的共用點位）。

## 找不到或未採用

- **大彰化東北**：航船布告中沒有找到。
- **大彰化競價**：航船布告中沒有找到可對應的名稱。
- **台電〈離岸風力區塊開發共同廊道 GPS 點位座標〉**：www.taipower.com.tw 回應 403（拒絕自動下載），未取得。
- **〈彰化風場航行空間船舶交通服務指南〉（links.taichung.gov.tw）**：連線被重置，未取得；但同一份指南的全文已收錄在 114 年第 142 號航船布告，lanes.geojson 用的是那份。

## 原始資料

`data/raw/notices/` 是用到的布告 PDF 以 `pdftotext -layout` 轉出的文字，`index.json` 有每份的網頁與 PDF 網址。
## 其他來源

- 裝置容量 `capacity_mw`：經濟部能源署〈風力發電單一服務窗口〉離岸頁 https://ea01.moeaea.gov.tw/d0107/Dynamo（快照 `data/raw/moeaea_offshore_2026-12-09.txt`）。該頁只有已完工風場的容量，施工中風場維持 null。
- 大肚一號範圍：公開的開發計畫文件附圖（TWD97 二度分帶與經緯度兩欄互相吻合），點位存於 `data/raw/public/dadu1_boundary.tsv`。
