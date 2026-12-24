"""風電船名冊 → data/vessels.json

船名、MMSI、IMO、尺寸、船種只取公告或公開報導寫明的；沒寫船種又查不到報導的船不收。
kind：ctv 人員運輸船、sov 運維母船、install 安裝船、cable 佈纜船、lift 重吊船、heavy 拋石船、dredge 挖泥船、csv 離岸工程船、work 離岸支援船與拖船、barge 駁船
公告沒寫船種、但附了船舶照片而且看得出來的，stated 寫「公告照片：…」
欄位：名稱、MMSI、IMO、kind、來源寫的船種、船長、船寬、來源代號（第一個是船種依據）、3D 外型（同船種但樣子差很多時才寫，名稱見 farm3d-scene.js 的 shipShapes）
"""
import json
import os

RETRIEVED = "2026-12-23"
N = "https://www.motcmpb.gov.tw/Information/Detail/%s?SiteId=1&NodeId=483"
SOURCES = {
    "fm_found": ("航港局礙航公告：渢妙水下基礎及海上變電站安裝作業", N % "1438cea7-3ae9-4339-a4e8-b46b8f6c6add"),
    "fm_scour": ("航港局礙航公告：渢妙水下基礎保護工程作業", N % "caa0da59-ec6c-4c97-9e5e-c3500bf6dd51"),
    "fm_cable": ("航港局礙航公告：渢妙風力發電計畫第一期作業", N % "0162591d-8f92-49f7-886b-afffeeaf6ae4"),
    "zn_om": ("航港局礙航公告：中能離岸風場維護運轉工作", N % "a6478040-5bb4-416a-b5f9-e509936c059e"),
    "zn_ships": ("航港局礙航公告：中能風場運維工作船舶", N % "44c4193b-a5ac-423d-a645-8f781a6c5407"),
    "cf_ships": ("航港局礙航公告：彰芳暨西島風場維護船舶", N % "99da0ca0-b633-4813-abb4-4b62e1b661a4"),
    "cf_ships0": ("航港局礙航公告：彰芳暨西島風場維護作業", N % "3cef54cf-bc1e-4faf-8eb4-5d7e99a0b5d9"),
    "hl_wtg": ("航港局礙航公告：海龍海床整平及風機運輸安裝", N % "5c1b8295-b710-4a4f-99b8-dd1ea3a2c5c9"),
    "hl_cable": ("航港局礙航公告：海龍電纜鋪設支援及拋石保護", N % "2ab11a41-92cd-473f-969a-e09a0c212214"),
    "gc24": ("航港局礙航公告：大彰化西南第二階段暨西北相關作業", N % "22656ecf-58dd-4064-a4d2-aa237a84378c"),
    "tpc2_cable": ("航港局礙航公告：台電二期海纜鋪設作業", N % "ec0d12d3-d9ae-4786-a6f7-841995e8b720"),
    "tx_pipe": ("航港局礙航公告：通霄電廠海底輸氣管道工程", N % "3db3cd38-8573-41bf-b93d-21cbcd0b425b"),
    "tpc2_found": ("航港局礙航公告：台電二期水下基礎安裝", N % "19430a53-8483-4f21-a5dc-6881ffeddb54"),
    "fo_om": ("航港局礙航公告：海洋竹南風場維護船舶", N % "4c336a57-4c14-45f5-a610-bef953424776"),
    "hg_lidar": ("航港局礙航公告：海廣風場浮動式光達作業", N % "cf306e43-6a30-4b69-b9fb-fa591e5d82bb"),
    "umo_reflag": ("Maritime Executive：U-Ming Marine Offshore 兩艘 CTV", "https://maritime-executive.com/corporate/u-ming-marine-offshore-reflags-vessels-for-offshore-wind-contracts"),
    "umo_new": ("Maritime Executive：UMO Green、UMO Jade 交船", "https://maritime-executive.com/corporate/marsun-delivers-umo-green-umo-jade"),
    "phoenix": ("offshoreWIND.biz：CWind Taiwan CTV", "https://www.offshorewind.biz/2020/11/10/cwind-taiwans-new-ctv-tandem-starts-working-at-yunlin-owf"),
    "pesanach": ("Baird Maritime：CWind Pesanach", "https://www.bairdmaritime.com/offshore/vessels-rigs/crewboats/vessel-review-cwind-pesanach-fast-versatile-crewboat-for-taiwanese-waters"),
    "aesen": ("AESEN 船隊：人員運輸船", "https://aesengroup.com/fleet/crew-transfer-vessel/"),
    "cfa1": ("東方風能：彰漁1號", "https://www.dfo.com.tw/service-detail/CFA-1-3/"),
    "cfa3": ("東方風能：彰漁3號", "https://www.dfo.com.tw/service-detail/43/"),
    "tss1": ("VARD：TSS Pioneer", "https://www.vard.com/articles/tss-pioneer-delivered"),
    "tss1_id": ("MagicPort：TSS Pioneer（MMSI）", "https://magicport.ai/vessels/offshore/tss-pioneer-mmsi-416007689"),
    "tss2": ("Damen：CSOV TSS Cruiser", "https://www.damen.com/insights-center/news/damen-delivers-csov-9020-tss-cruiser-to-ta-san-shang-marine-co-ltd"),
    "tss2_id": ("MagicPort：TSS Cruiser（MMSI）", "https://magicport.ai/vessels/offshore/tss-cruiser-mmsi-416091000"),
    "archer": ("Baird Maritime：CSOV Wind Archer", "https://www.bairdmaritime.com/amp/story/offshore/offshore-support-maintenance/vessel-review-wind-archer-marco-polo-marines-csov-to-support-offshore-wind-projects-in-the-far-east"),
    "breeze": ("VARD：Norwind Breeze", "https://vard.com/articles/vard-delivered-norwind-offshores-first-vessel-norwind-breeze-goes-straight-into-operation"),
    "windcat": ("CMB.TECH：CSOV Windcat Rotterdam", "https://cmb.tech/news/official-launch-of-windcat-rotterdam-the-first-windcat-csov-in-the-elevation-series"),
    "maker": ("offshoreWIND.biz：Wind Maker", "https://www.offshorewind.biz/2025/03/19/cadelers-wind-maker-arrives-in-taiwan-ahead-of-work-at-orsteds-greater-changhua-2b-4-sites"),
    "bluewind": ("offshoreWIND.biz：Blue Wind", "https://www.offshorewind.biz/2023/03/21/shimizu-corporation-takes-delivery-of-mega-jack-up/"),
    "zaratan": ("offshoreWIND.biz：Seajacks Zaratan", "https://offshorewind.biz/2012/05/24/uk-seajacks-takes-delivery-of-new-self-propelled-jack-up-vessel-seajacks-zaratan"),
    "zaratan_id": ("MagicPort：Wind Zaratan（MMSI）", "https://magicport.ai/vessels/offshore/wind-zaratan-mmsi-538012969"),
    "adventurer": ("DeepOcean：Orient Adventurer", "https://www.deepoceangroup.com/vessels/orient-adventurer"),
    "adventurer_id": ("MagicPort：Orient Adventurer（MMSI）", "https://magicport.ai/vessels/offshore/orient-adventurer-mmsi-538009865"),
    "boudeuse": ("DredgePoint：La Boudeuse", "https://dredgepoint.org/equipment/la-boudeuse"),
    "falcon2": ("東方風能：宏隼2號", "https://www.dfo.com.tw/en/service-detail/40/"),
    "inspirer": ("Baird Maritime：Orient Inspirer", "https://www.bairdmaritime.com/offshore/offshore-support-maintenance/orient-inspirer-review-hybrid-vessel"),
    "inspirer_id": ("vesseltracker：Orient Inspirer（MMSI、IMO）", "https://www.vesseltracker.com/en/Ships/Orient-Inspirer-1071288.html"),
    "artemis": ("Yi Hai Offshore：Artemis 規格書", "https://yihaioffshore.com/assets/download/Artemis_General_Specification_July_2025.pdf"),
    "artemis_id": ("VesselFinder：Artemis（MMSI、IMO）", "https://www.vesselfinder.com/vessels/details/1034448"),
    "developer": ("TrustedDocks：SFE Developer", "https://www.trusteddocks.com/vessel/9970052-sfe-developer"),
    "developer_id": ("VesselFinder：SFE Developer（MMSI、尺寸）", "https://www.vesselfinder.com/vessels/details/9970052"),
    "hercules_id": ("MagicPort：SFE Hercules（MMSI）", "https://magicport.ai/vessels/offshore/sfe-hercules-mmsi-352004010"),
    "pioneer_id": ("MagicPort：SFE Pioneer（MMSI）", "https://magicport.ai/vessels/offshore/sfe-pioneer-mmsi-352537000"),
    "express80_id": ("MagicPort：Wind Express 80（MMSI、尺寸）", "https://magicport.ai/vessels/offshore/wind-express-80-mmsi-416012297"),
    "haiduong": ("MyShipTracking：Hai Duong 06", "https://www.myshiptracking.com/vessels/hai-duong-06-mmsi-574005720-imo-9388625"),
    "haiduong_id": ("VesselFinder：Hai Duong 06（尺寸）", "https://www.vesselfinder.com/vessels/details/9388625"),
    "tiamat_id": ("Boskalis：Boka Tiamat 規格表（IMO）", "https://boskalis.com/media/eunhpewi/boka_tiamat.pdf"),
    "hornbill": ("Baird Maritime：Fugro 又德風場地質調查", "https://www.bairdmaritime.com/offshore/exploration-development/subsea-surveying/fugro-secures-geotechnical-site-investigation-contract-for-offshore-wind-farm-in-taiwan"),
    "hornbill_id": ("VesselFinder：Pacific Hornbill（MMSI、尺寸）", "https://www.vesselfinder.com/vessels/details/9579119"),
    "zenith": ("MagicPort：MP Zenith", "https://magicport.ai/vessels/offshore/mp-zenith-mmsi-416106000"),
    "maker_dim": ("Baird Maritime：Wind Maker（尺寸）", "https://www.bairdmaritime.com/offshore/vessels-rigs/jackups-liftboats/vessel-review-wind-maker-cadeler-places-new-large-capacity-jackup-into-service"),
    "canyon": ("Helix：Grand Canyon II", "https://helixesg.com/our-assets/grand-canyon-ii"),
}
CTV, SOV, JACK = "人員運輸船", "運維母船", "自升式安裝船"
SHIPS = [
    # 人員運輸船
    ("裕風3號 UMO Mistral", 416008897, None, "ctv", CTV, None, None, "umo_reflag zn_ships"),
    ("裕風5號 UMO Scirocco", 416008896, None, "ctv", CTV, None, None, "umo_reflag zn_ships"),
    # 公告把 UMO Green 和 UMO Jade 寫成同一個 MMSI，兩艘是同型 CTV，不影響船種
    ("裕風6號 UMO Green／裕風7號 UMO Jade", 416255800, None, "ctv", "人員運輸船 Crew transfer vessel", 30, 11, "zn_om umo_new"),
    ("宏隼5號 Falcon 5", 416006809, 9908009, "ctv", "人員運輸船 Crew transfer vessel", 27, 10, "zn_om"),
    ("汐威奔騰 CWind Phantom", 416005829, 9770490, "ctv", "人員運輸船 Crew transfer vessel", 29, None, "zn_om"),
    ("汐威奔馳 CWind Phoenix", 416006678, None, "ctv", CTV, None, None, "phoenix zn_ships"),
    ("奔娜 CWind Pesanach", 416008889, None, "ctv", CTV, None, None, "pesanach zn_ships"),
    ("迅風2號 AESEN WIND 02", 416013185, 1055296, "ctv", CTV, 27.1, None, "aesen cf_ships"),
    ("彰漁1號 CFA No.1", 416012313, 1041740, "ctv", CTV, None, None, "cfa1 cf_ships"),
    ("彰漁3號 CFA No.3", 416012793, None, "ctv", CTV, None, None, "cfa3 cf_ships"),
    ("Prosperous 3", 416010493, 9990076, "ctv", "CTV", 27.4, 8.9, "fm_found"),
    ("Prosperous 6", 416016054, 1114212, "ctv", "CTV", 28.4, 9.13, "fm_found"),
    ("臺港22601號 TIPM No.22601", 416005553, 9854430, "ctv", "CTV", 26, 9.8, "fm_cable"),
    ("臺港22602號 TIPM No.22602", 416005554, 9854442, "ctv", "CTV", 26, 9.8, "fm_cable"),
    ("臺港22605號 TIPM No.22605", 416006191, 9927249, "ctv", "CTV", 24.42, 10.17, "fm_cable"),
    ("宏隼2號 Falcon No.2", 416006193, 9884069, "ctv", CTV, 26.8, None, "falcon2"),
    ("宏隼3號 Falcon 3", 416006165, 9894002, "ctv", "公告照片：雙體人員運輸船", 26.3, 10.3, "cf_ships fm_cable"),
    ("臺港22603號 TIPM No.22603", 416006189, 9909833, "ctv", "公告照片：雙體人員運輸船", 24.46, 10.17, "fo_om"),
    ("Wind Express 80", 416012297, 1055284, "ctv", "公告照片：雙體人員運輸船（載 12 名人員）", 27, 9, "tpc2_cable express80_id"),
    ("MP Dagoda", 416013949, None, "ctv", "公告照片：雙體人員運輸船", None, None, "zn_ships"),
    ("JCAT SIX", 431026553, None, "ctv", "公告照片：雙體人員運輸船", None, None, "zn_ships"),
    # 運維母船
    ("Orient Inspirer", [416101000, 636025304], 1071288, "sov", SOV, 102.76, 19.5, "inspirer inspirer_id"),
    ("畢諾克 MMA Pinnacle", 533130779, 9696187, "sov", "風機安裝支援船 Service Operations Vessel", 88, 22, "zn_om", "csv"),
    ("TSS Pioneer", 416007689, 9911094, "sov", SOV, 85.48, 19.5, "tss1 tss1_id"),
    ("TSS Cruiser", 416091000, None, "sov", SOV, 90, 20, "tss2 tss2_id"),
    ("馬可阿策 MP Wind Archer（御風輪 Wind Archer）", [416089000, 636024795], 9987732, "sov", SOV, 83, 21, "archer cf_ships cf_ships0"),
    ("Norwind Breeze", 257981000, 9745079, "sov", SOV, None, None, "breeze cf_ships"),
    ("Windcat Rotterdam", 205331000, None, "sov", SOV, None, None, "windcat cf_ships"),
    # 自升式安裝船
    ("Sea Challenger", 219019002, 9658290, "install", "風機安裝船 Jack-up Vessel", 132.4, 46, "hl_wtg", "install_tube"),
    ("Wind Maker", 538010479, 9939060, "install", JACK, 148, 56, "maker cf_ships maker_dim"),
    ("蔚藍旋風輪 Blue Wind", 431773000, None, "install", JACK, 142, None, "bluewind cf_ships"),
    ("海上英雄 Seajacks Zaratan（Wind Zaratan）", [431050000, 538012969], 9596571, "install", JACK, 81, 41, "zaratan cf_ships zaratan_id"),
    ("Artemis", 416095000, 1034448, "install", "自升式安裝船（四支樁腳、1,600 噸吊車）", None, None, "artemis artemis_id"),
    ("SFE Developer", 352003414, 9970052, "install", "自升式平台 Self-elevating unit", 131, 48, "developer developer_id"),
    # 佈纜船
    ("Skandi Connector", 219275000, 9743813, "cable", "佈纜船 Cable Laying vessel", 120.42, 27.5, "hl_cable"),
    ("Orient Adventurer", 538009865, 9664706, "cable", "佈纜船", 130, 25, "tpc2_cable adventurer adventurer_id"),
    ("Miraero", 440041000, None, "cable", "海纜敷設船", 64.32, 14.95, "tpc2_cable", "work"),
    ("Willem de Vlamingh", [], 9573074, "cable", "海纜安裝", 115, 23, "fm_cable"),
    # 重吊船
    ("環海翡翠輪 Green Jade", 416073000, 9915038, "lift", "Heavy Lift Floating Crane Vessel（浮式重吊船）", 216.5, 49, "fm_found", "lift_jade"),
    ("SFE Hercules", 352004010, 1021439, "lift", "Heavy lift vessel（重吊船）", 200.8, 48, "tpc2_found hercules_id"),
    # 拋石船、挖泥船
    ("普拉托 Joseph Plateau", 253533000, 9619000, "heavy", "拋石保護船 Rock installation vessel", 191.5, 40, "hl_cable"),
    ("Seahorse", 244137000, 8213744, "heavy", "DP2 Fall Pipe Vessel（落管拋石船）", 153.23, 38, "gc24"),
    ("La Boudeuse", 253035000, 9303338, "heavy", "拋石船", 99, 19, "boudeuse zn_ships"),
    ("Boka Atlantic", 538007721, 9545675, "csv", "Offshore Construction Vessel（離岸工程船）", 115.4, 28, "gc24"),
    ("Brabo", 525401386, 9382372, "dredge", "Dredger（挖泥船）", 122.19, 28, "gc24"),
    ("Nile River", 246472000, 9187007, "dredge", "海床整平船 Seabed Levelling Vessel", 144, 28, "hl_wtg gc24"),
    ("DLS-4200", 470212000, 9593490, "csv", "管道鋪設船 Pipe laying vessel", None, None, "tx_pipe"),
    ("Boka Tiamat", 205083000, 9792527, "csv", "離岸支援船（離岸工程船）", 98.1, 20, "tpc2_cable tiamat_id"),
    # SFE Pioneer 在台電二期基礎的公告寫 132×48 m，和總噸位 3,599 對不上，改用同風場海纜公告的 73.2×19.2 m
    ("SFE Pioneer", 352537000, 9413200, "csv", "Multi-Purpose Support Vessel（多功能支援船）", 73.2, 19.2, "tpc2_cable tpc2_found pioneer_id"),
    # 離岸支援船、拖船
    ("Go Explorer", 368230820, None, "work", "公告照片：離岸支援船", None, None, "zn_ships"),
    ("太平洋犀鳥 Pacific Hornbill", 416006812, 9579119, "work", "地質鑽探船", 88.1, 19, "hornbill hornbill_id"),
    ("MP Zenith", [416106000, 563345600], 9743356, "work", "Offshore tug/supply ship（離岸拖船／補給船）", 76, 18, "zenith"),
    ("MP Prospect", [], 9760689, "work", "公告照片：離岸支援船", 70, 16.6, "tpc2_found"),
    ("全港通503號 APT No.503", 416007985, None, "work", "公告照片：離岸拖船", None, None, "cf_ships"),
    ("寶拉麗絲二號 Polaris II", 416006689, 9522453, "work", "公告照片：離岸拖船", 45.79, 13.2, "hg_lidar"),
    ("寶拉麗絲三號 Polaris III", 416006264, 9533971, "work", "公告照片：離岸拖船", 49, 13.2, "hg_lidar"),
    ("CSBC No.11", [], 9709752, "work", "Tug（拖船）", 38.1, 11, "tpc2_found"),
    ("威望 MMA Prestige", 533130592, 9696175, "work", "Multipurpose Support Vessel（多功能支援船）", 87.8, 22, "fm_found"),
    ("警惕 MMA Vigilant", 563580000, 9651931, "work", "MSV（多功能支援船）", 83.6, 20, "fm_scour"),
    ("Normand Australis", 258096000, 9502477, "csv", "MSV（多功能支援船）", 82.2, 20.4, "fm_scour"),
    ("Normand Baltic", 235077315, 9468190, "csv", "Offshore Construction Support Vessel（離岸工程支援船）", 96.3, 20, "gc24"),
    ("東方建設者 Orient Constructor", 416007369, 9682148, "csv", "多功能支援船 Installation Support Vessel", 115.4, 22, "hl_cable"),
    ("騰遠號 Go Supporter", 538005394, 9483059, "work", "多功能支援船 Installation Support Vessel", 78.56, 20.4, "hl_cable"),
    ("東方探勘者 Orient Explorer", 416255500, 9625114, "work", "調查船 Survey Vessel", 60, 16, "hl_wtg"),
    ("大峽谷二號 Grand Canyon II", 257038580, 9653874, "csv", "多功能工程支援船", None, None, "canyon cf_ships0"),
    ("Sunny Bright", 416254700, 9668520, "work", "離岸作業支援船 Offshore Support Vessel", None, None, "tx_pipe"),
    ("Pacific Hawk", 563138200, 9579092, "work", "Platform Supply Vessel（平台補給船）", 78.14, 19, "fm_found"),
    ("Vallianz Commander", 566581000, 9503055, "work", "Anchor handling tug supply（錨作業拖船）", 76, 16.8, "fm_found"),
    ("MP Prowess", 565350000, 9725811, "work", "錨作業拖船 Anchor Handling Tug", None, None, "tx_pipe"),
    ("探勘船克里司朵號 MMA Crystal", 416254600, 9594212, "work", "Tug（拖船）", 70.05, 17, "fm_found"),
    ("CSBC 16", 416080000, 9559030, "work", "Tug（拖船）", 76, 18.5, "fm_found"),
    ("Binh An", 574335000, 9246126, "work", "Tug（拖船）", 60.4, 15, "fm_found"),
    ("Hai Duong 06", 574005720, 9388625, "work", "Anchor Handling Vessel（錨作業拖船）", 73.2, 20, "haiduong haiduong_id"),
    # 駁船
    ("CSBC No.15", 416046000, None, "barge", "Barge（駁船）", 140, 41, "fm_found tpc2_found"),
    ("TIPM 514001", 416006589, None, "barge", "Barge（駁船）", 134.44, 41, "fm_found"),
    ("EOS 4002", 416058000, None, "barge", "Barge（駁船）", 122, 36.6, "fm_found"),
]


def imo_ok(n):
    s = str(n)
    return len(s) == 7 and sum(int(d) * w for d, w in zip(s, range(7, 1, -1))) % 10 == int(s[6])


def build():
    ships, seen, used = [], set(), set()
    for name, mmsi, imo, kind, stated, length, beam, src, *shape in SHIPS:
        ids, src = mmsi if isinstance(mmsi, list) else [mmsi], src.split()
        assert ids or imo, name
        assert kind in ("ctv", "sov", "install", "lift", "cable", "heavy", "dredge", "csv", "work", "barge"), name
        assert imo is None or imo_ok(imo), f"{name} 的 IMO 檢查碼不對"
        for k in ids + ([imo] if imo else []):
            assert k not in seen, f"{name} 的 {k} 重複"
            seen.add(k)
        assert all(200000000 <= m < 800000000 for m in ids), name
        used.update(src)
        assert set(src) <= set(SOURCES), name
        row = {"name": name, "mmsi": ids, "imo": imo, "kind": kind, "stated": stated, "len": length, "beam": beam, "src": src, "shape": shape[0] if shape else None}
        ships.append({k: v for k, v in row.items() if v is not None})
    assert used == set(SOURCES), set(SOURCES) - used
    return {"retrieved": RETRIEVED, "sources": {k: {"title": t, "url": u} for k, (t, u) in SOURCES.items()}, "ships": ships}


if __name__ == "__main__":
    d = build()
    out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "vessels.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
        f.write("\n")
    n = {}
    for s in d["ships"]:
        n[s["kind"]] = n.get(s["kind"], 0) + 1
    print("data/vessels.json", len(d["ships"]), n)
