# 這裡的 WiFi

手機或筆電打開網頁 → 取得目前位置 → 從附近的店選你所在的那家 → 看它公開提供的 WiFi 名稱和密碼。

純靜態網站，不需要後端。可直接放在 GitHub Pages。

## 運作方式

| 步驟 | 做法 | 資料來源 |
|---|---|---|
| 1. 定位 | 瀏覽器 Geolocation API | 使用者裝置 |
| 2. 附近店家 | 查詢半徑 100 / 200 / 500 公尺內有名稱的店 | OpenStreetMap（Overpass API） |
| 3. 密碼 | 比對自己維護的資料 | `data/stores.json` |
| 備援 | 定位失敗或誤差太大時，改用地址搜尋 | OpenStreetMap（Nominatim） |

`data/stores.json` 裡的店就算 OpenStreetMap 沒收錄，也會出現在清單上。

## 部署到 GitHub Pages

1. 在 GitHub 建一個 repo（例如 `wifi-here`），把這個資料夾的所有檔案推上去，包含 `.github/` 和 `.nojekyll`。
2. 到 repo 的 **Settings → Pages**。
3. Source 選 **Deploy from a branch**，Branch 選 `main`、資料夾選 `/ (root)`，按 Save。
4. 約一分鐘後，打開 `https://<你的帳號>.github.io/wifi-here/`。

GitHub Pages 是 HTTPS，所以定位和複製功能都能用。

## 本機測試

`fetch` 不能讀 `file://`，要用本機伺服器開：

```bash
python -m http.server 8000
# 或
npx serve .
```

打開 `http://localhost:8000`。`localhost` 也算安全來源，所以定位可以用。

不想定位時，用網址直接指定座標：

```
http://localhost:8000/?lat=25.0478&lng=121.517&label=台北車站
```

或按首頁的「看示範（台北車站）」。

## 新增店家密碼

**只收錄店家公開提供給客人的密碼**（貼在牆上、印在收據或菜單、店員告知）。不要放私人網路或員工網路。`stores.json` 是公開檔案，任何人都看得到。

在 `data/stores.json` 的 `stores` 加一筆：

```json
{
  "id": "taipei-some-cafe",
  "name": "某某咖啡",
  "lat": 25.04761,
  "lng": 121.51682,
  "osm": "node/1234567890",
  "category": "咖啡廳",
  "wifi": [
    { "ssid": "SomeCafe_Guest", "password": "abc12345", "security": "WPA", "note": "2.4 GHz" },
    { "ssid": "SomeCafe_Free", "security": "open", "note": "連上後要在網頁按同意" }
  ],
  "source": "櫃檯公告",
  "verified": "2026-12-06"
}
```

| 欄位 | 必填 | 說明 |
|---|---|---|
| `id` | ✓ | 唯一代號，英數和 `-` |
| `name` | ✓ | 店名 |
| `lat` / `lng` | ✓ | 座標。在 Google Maps 長按店家位置就能複製 |
| `wifi` | ✓ | 一筆以上。`security` 填 `WPA`、`WEP` 或 `open`（不用密碼） |
| `osm` |  | OpenStreetMap 的元素 ID，最準的對應方式（見下方） |
| `category` |  | 只有 OSM 沒收錄這家店時才會用到 |
| `source` |  | 從哪裡看到這組密碼 |
| `verified` |  | 最後確認日期，`YYYY-MM-DD` |

改完先跑檢查：

```bash
node scripts/validate-data.mjs
```

推上 GitHub 時，`.github/workflows/check.yml` 會自動跑一次。格式錯誤時 Action 會顯示紅叉。

### 資料怎麼對應到 OSM 的店

依序比對，先符合的先用：

1. `osm` 欄位和 OSM 元素 ID 相同。
2. 店名相符（忽略空白、標點、全半形），且兩個座標相距 60 公尺內。
3. 都對不上：當成獨立的一家店加進清單。

**找 OSM ID：** 在 [openstreetmap.org](https://www.openstreetmap.org) 搜尋店家，點進去後網址會是 `.../node/1234567890`。把 `node/1234567890` 填進 `osm`。

### 連鎖店共用密碼

同一品牌所有分店用同一組 WiFi 時，加在 `brands`，不用每家分店各寫一筆：

```json
{
  "id": "some-chain",
  "name": "某某連鎖咖啡",
  "match": {
    "wikidata": "Q00000000",
    "brand": ["某某咖啡", "Some Coffee"],
    "nameIncludes": ["某某咖啡"]
  },
  "wifi": [{ "ssid": "SomeCoffee_Free", "security": "open", "note": "需網頁登入" }],
  "source": "官網",
  "verified": "2026-12-06"
}
```

`match` 會比對 OSM 的 `brand:wikidata`、`brand` 標籤和店名，至少填一種。`stores` 裡的單店資料會優先於品牌資料。

## 讓使用者回報

放在 GitHub Pages 上時，詳情頁會出現「新增這家店的密碼」或「密碼不對？回報」連結。它會開一個 GitHub issue，並自動帶入店名、座標、OSM ID（使用 `.github/ISSUE_TEMPLATE/wifi-report.yml` 表單）。你看過 issue 後，再手動加進 `stores.json`。

想導到別的地方，改 `js/app.js` 裡的 `CONFIG.issueUrl`。

## 設定

都在 `js/app.js` 最上面的 `CONFIG`：

| 設定 | 預設 | 說明 |
|---|---|---|
| `overpassEndpoints` | private.coffee → mail.ru | 查附近店家的伺服器，依序嘗試，前一台失敗就換下一台 |
| `defaultRadius` | `200` | 預設搜尋半徑（公尺）。也要同步改 `index.html` 裡預設勾選的選項 |
| `mergeDistance` | `60` | 店名相符時，座標最多差幾公尺算同一家 |
| `poorAccuracy` | `150` | 定位誤差超過這個值就提醒使用者改用地址 |
| `demo` | 台北車站 | 「看示範」的座標 |
| `issueUrl` | 空白（自動） | 回報連結 |

**關於 Overpass 伺服器：** OpenStreetMap wiki 說主站 `overpass-api.de` 不建議給網站使用，所以沒放。預設先用 `overpass.private.coffee`（wiki 上可免費用於任何專案），失敗時改用 `maps.mail.ru`。公開伺服器偶爾會掛掉或很慢；都失敗時，網頁仍會列出 `stores.json` 裡的店。流量大時請先通知對方，或改用需要 API 金鑰的 NextGIS 等服務。

## 已知限制

- 網頁讀不到附近有哪些 WiFi，也不能幫手機自動連線（瀏覽器沒開放這類 API）。只能顯示名稱和密碼，讓使用者自己輸入，或掃 QR 碼。
- 筆電通常用 WiFi / IP 定位，誤差可能好幾百公尺。網頁會提醒並提供地址搜尋。
- OpenStreetMap 在台灣的小店收錄可能不完整。沒收錄的店，加進 `stores.json` 就會出現。
- 範例資料（`"sample": true`）都是虛構的，正式上線前請刪掉。

## 檔案結構

```
index.html                 頁面
styles.css                 樣式
js/app.js                  畫面與流程（定位、查詢、詳情、複製、QR 碼）
js/core.js                 純邏輯（距離、Overpass 查詢與解析、資料合併）
data/stores.json           店家密碼資料
vendor/qrcode.js           QR 碼產生器（MIT，Kazuhiko Arase）
fonts/                     Atkinson Hyperlegible Next / Mono（OFL）
scripts/validate-data.mjs  資料格式檢查
tests/core.test.mjs        單元測試：node --test tests/*.test.mjs
.github/                   自動檢查、回報表單
```

## 授權

- 程式：自行決定。
- 店家位置資料 © OpenStreetMap 貢獻者，ODbL 授權。網頁頁尾已標示來源。
- 字型 Atkinson Hyperlegible：SIL Open Font License（`fonts/OFL.txt`）。
- QR 碼產生器 qrcode-generator：MIT。
