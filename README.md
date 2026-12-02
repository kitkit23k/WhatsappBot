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

- `用 50 午餐` 或 `用50午餐`：記錄 50 元支出；指令、金額和備註間的空格可省略
- `用 100 早`：可用早／早餐、午／午餐、晚／夜／晚餐快速記錄餐費；簡寫會自動統一成早餐、午餐或晚餐
- `入 3000` 或 `入3000`：記錄放入，備註可省略
- `入 100 退款` 或 `入100退款`：記錄放入並加上備註
- `.help`：顯示指令和簡短說明
- `統計`：統計上次結算至今的放入、支出、結餘及每位用戶的支出
- `結算`：輸出本期統計並開始新一期；自動在新一期記入 3000 元放入
- `2026-11-29` 或 `20261129`：開啟日期選單：1 查看、2 修改、3 增加、4 退出
- `刪除`：刪除此用戶在該群組最後一筆紀錄

日期選單選擇查看後，可選用輸入日期，或再輸入另一日期查看兩日期（含首尾）間的統計及逐日交易明細；日期順序會自動排序。明細依日期列出 `用`／`入`、金額、備註及用戶。日期可輸入 `YYYY-MM-DD` 或 `YYYYMMDD`。日期選單的修改只列出發起者自己的紀錄；選取編號後輸入新的 `用`／`入` 指令，確認後會更新原紀錄。增加可選支出或放入，並沿用記帳確認流程。記錄支出／放入及刪除前，Bot 會先詢問確認：回覆 `1` 執行；記帳時回覆 `2` 取消並重新輸入修改後的完整指令，刪除時回覆 `2` 取消刪除。請在 5 分鐘內確認；逾時或 Bot 重啟後需重新輸入指令。所有 bot 回覆會引用原訊息。金額須為正數；目前支援整數與小數。各用戶支出使用 WhatsApp 提供的顯示名稱；若沒有名稱，會顯示參與者 ID（可能是 LID，並非電話號碼）。

## Render Free Web Service 部署

1. 將專案推送至 GitHub，於 Render 建立 **Web Service** 並連接該 repository。
2. 設定 **Build Command**：`npm install`；**Start Command**：`npm start`。使用 Node.js 20.19 或更新版本。
3. 在 Render 的 Environment 設定：
   - `MONGO_URI`：Atlas connection string，連線資料庫名稱使用 `ledger`。
   - `WA_PHONE`：含國碼的 WhatsApp 號碼，不加 `+`；僅 `WA_PAIRING_MODE=code` 時需要。
   - `WA_PAIRING_MODE`：選填，預設 `code`；需要 QR 配對時設為 `qr`。
   - `PORT`：由 Render 自動提供，不需手動指定。
4. 部署後到 Render logs 取得配對碼，依本機啟動步驟完成配對。session 會保存在 MongoDB `ledger.auth`，交易保存在 `ledger.tx`。

程式會在 Render 的 `PORT` 啟動 HTTP endpoint：`/` 回應 `ok`；`/health` 在 WhatsApp 已連線時回應 HTTP 200 和 `{"status":"connected"}`，未連線時回應 HTTP 503 和 `{"status":"disconnected"}`。UptimeRobot 應監測 `/health`，才能在 WhatsApp session 斷線時發出警報。非登出型斷線會以逐步增加的間隔重連，最長等待 5 分鐘；穩定連線 30 秒後重試間隔重設。每 10 分鐘監測可降低 Free Web Service 閒置休眠機會；外部保活不保證能覆蓋 Render 的平台重啟或 UptimeRobot 自身故障。

## MongoDB Atlas

如需改用 QR 配對，於 Render Environment 設定 `WA_PAIRING_MODE=qr` 並重新部署；在 Logs 開啟最新的限時 QR 連結，手機 WhatsApp「已連結裝置」掃描頁面上的 QR。QR 連結是登入憑證，兩分鐘後失效，請勿分享連結或 QR 圖片。

首次部署此功能時，統計週期從當月 1 日起算；之後只有群組成員輸入 `結算` 才會切換週期。結算會輸出完整日期區間的統計，不刪除歷史交易，並在新一期自動記入 3000 元收入；之後 `統計` 顯示上次結算至現在的數據。

MongoDB `ledger` 另使用 `settlementState` 集合儲存各群組的統計起點；交易歷史仍保留在 `tx`。使用 M0 cluster，程式會建立 `tx` 的 `{ groupId: 1, createdAt: -1 }` 索引。Atlas Network Access 可設定 `0.0.0.0/0` 以供 Render 動態出口 IP 連線，但務必使用高強度、獨立的資料庫密碼，並限制資料庫使用者權限。切勿將 URI、配對碼或 auth session 提交到 GitHub。
