<<<<<<< HEAD
# WhatsApp 群組記帳 Bot

使用 Node.js ESM、Baileys 7.x 與 MongoDB Atlas 的 WhatsApp 群組記帳 bot。Baileys 是非官方 WhatsApp Web 用戶端，使用時可能有帳號停權風險；建議使用副號碼。

## 本機啟動

需求：Node.js 20.19 以上與 MongoDB Atlas URI。

```powershell
npm install
$env:MONGO_URI="mongodb+srv://<user>:<password>@<cluster>/ledger?retryWrites=true&w=majority"
$env:WA_PHONE="<國碼加電話號碼，不加 +>"
npm start
```

第一次啟動時，終端機會印出配對碼。在 WhatsApp 手機版開啟「已連結的裝置」→「連結裝置」→「使用電話號碼連結」，輸入配對碼。不要公開配對碼或 `auth` 集合內容；`auth` 保存可登入的 session。

## 群組指令

- `用 50 午餐`：記錄 50 元支出
- `入 100 退款`：記錄 100 元收入
- `統計`：統計伺服器當月收入、支出與結餘
- `統計 2026-11`：統計指定月份
- `刪除`：刪除此用戶在該群組最後一筆紀錄

所有 bot 回覆會引用原訊息。金額須為正數；目前支援整數與小數。

## Render Free Web Service 部署

1. 將專案推送至 GitHub，於 Render 建立 **Web Service** 並連接該 repository。
2. 設定 **Build Command**：`npm install`；**Start Command**：`npm start`。使用 Node.js 20.19 或更新版本。
3. 在 Render 的 Environment 設定：
   - `MONGO_URI`：Atlas connection string，連線資料庫名稱使用 `ledger`。
   - `WA_PHONE`：含國碼的 WhatsApp 號碼，不加 `+`。
   - `PORT`：由 Render 自動提供，不需手動指定。
4. 部署後到 Render logs 取得配對碼，依本機啟動步驟完成配對。session 會保存在 MongoDB `ledger.auth`，交易保存在 `ledger.tx`。

程式會在 Render 的 `PORT` 啟動 HTTP health endpoint，任何路徑皆回應 `ok`。如需降低 Free Web Service 閒置休眠，可在 UptimeRobot 設定每 5 分鐘對 Render service URL 發送 HTTP monitor；外部保活不保證能覆蓋 Render 的平台限制。

## MongoDB Atlas

使用 M0 cluster，資料庫名稱為 `ledger`，程式會建立 `tx` 的 `{ groupId: 1, createdAt: -1 }` 索引。Atlas Network Access 可設定 `0.0.0.0/0` 以供 Render 動態出口 IP 連線，但務必使用高強度、獨立的資料庫密碼，並限制資料庫使用者權限。切勿將 URI、配對碼或 auth session 提交到 GitHub。
=======
# WhatsApp 群組記帳 Bot

使用 Node.js ESM、Baileys 7.x 與 MongoDB Atlas 的 WhatsApp 群組記帳 bot。Baileys 是非官方 WhatsApp Web 用戶端，使用時可能有帳號停權風險；建議使用副號碼。

## 本機啟動

需求：Node.js 20.19 以上與 MongoDB Atlas URI。

```powershell
npm install
$env:MONGO_URI="mongodb+srv://<user>:<password>@<cluster>/ledger?retryWrites=true&w=majority"
$env:WA_PHONE="<國碼加電話號碼，不加 +>"
npm start
```

第一次啟動時，終端機會印出配對碼。在 WhatsApp 手機版開啟「已連結的裝置」→「連結裝置」→「使用電話號碼連結」，輸入配對碼。不要公開配對碼或 `auth` 集合內容；`auth` 保存可登入的 session。

## 群組指令

- `用 50 午餐`：記錄 50 元支出
- `入 100 退款`：記錄 100 元收入
- `統計`：統計伺服器當月收入、支出與結餘
- `統計 2026-11`：統計指定月份
- `刪除`：刪除此用戶在該群組最後一筆紀錄

所有 bot 回覆會引用原訊息。金額須為正數；目前支援整數與小數。

## Render Free Web Service 部署

1. 將專案推送至 GitHub，於 Render 建立 **Web Service** 並連接該 repository。
2. 設定 **Build Command**：`npm install`；**Start Command**：`npm start`。使用 Node.js 20.19 或更新版本。
3. 在 Render 的 Environment 設定：
   - `MONGO_URI`：Atlas connection string，連線資料庫名稱使用 `ledger`。
   - `WA_PHONE`：含國碼的 WhatsApp 號碼，不加 `+`。
   - `PORT`：由 Render 自動提供，不需手動指定。
4. 部署後到 Render logs 取得配對碼，依本機啟動步驟完成配對。session 會保存在 MongoDB `ledger.auth`，交易保存在 `ledger.tx`。

程式會在 Render 的 `PORT` 啟動 HTTP health endpoint，任何路徑皆回應 `ok`。如需降低 Free Web Service 閒置休眠，可在 UptimeRobot 設定每 5 分鐘對 Render service URL 發送 HTTP monitor；外部保活不保證能覆蓋 Render 的平台限制。

## MongoDB Atlas

使用 M0 cluster，資料庫名稱為 `ledger`，程式會建立 `tx` 的 `{ groupId: 1, createdAt: -1 }` 索引。Atlas Network Access 可設定 `0.0.0.0/0` 以供 Render 動態出口 IP 連線，但務必使用高強度、獨立的資料庫密碼，並限制資料庫使用者權限。切勿將 URI、配對碼或 auth session 提交到 GitHub。
>>>>>>> 44d641085cf5e4bfa310e8efc8c831a08fa822df
