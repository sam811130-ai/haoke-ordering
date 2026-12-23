# 皓客食桌 QR 點餐系統（雲端版）

零依賴 Node.js（>=18），只要 `node server.js` 就能跑，監聽 `process.env.PORT || 3000`。
客人掃桌上 QR Code 用手機瀏覽器點餐（1–6 桌），廚房平板看訂單佇列，櫃檯平板結帳並編輯菜單。
中／泰／英三語切換（一次只顯示一種語言，菜序三語固定一致）。

## 本機試跑

```bash
cd haoke-ordering
node server.js
# 開 http://localhost:3000（櫃檯/廚房），客人：http://localhost:3000/?table=1
```

## 第一次使用設定

1. 開網站，切到「櫃檯」，設定櫃檯 PIN（4–8 位數字，沒有預設 PIN）。
2. 櫃檯 →「設定」→ 設定廚房 PIN（與櫃檯分開；廚房 PIN 不能結帳、不能改菜單）。
3. 櫃檯 →「QR Code」→ 確認網站網址是部署後的 https 網址 → 列印 1–6 桌 QR，貼上桌位。
4. 廚房平板開網站切到「廚房」用廚房 PIN 登入；櫃檯平板切到「櫃檯」登入。
5. PIN 連續打錯 5 次會鎖 5 分鐘。

## 部署

### Render
1. 把這個資料夾推到 GitHub，在 Render 建 **Web Service**，連上 repo。
2. Build Command 留空（或 `npm install`，無依賴），Start Command：`node server.js`。
3. 部署完成後拿到 `https://xxx.onrender.com`，填到櫃檯 QR 頁的網站網址。
4. **持久化**：Render 免費方案檔案系統是暫時的，重新部署資料（訂單、菜單修改、PIN）會重置。要保留請加 **Persistent Disk**（付費）掛載到專案目錄，或把 `data.json` 放在掛載路徑。

### Railway
1. Railway 建專案 → Deploy from GitHub repo，Start Command：`node server.js`（或用 package.json 的 start）。
2. Settings → Networking → Generate Domain，拿到 https 網址。
3. **持久化**：加 **Volume** 掛載到專案目錄，`data.json` 才不會在重新部署時消失。

### Fly.io
```bash
fly launch --no-deploy   # 選 Node，internal port 3000
fly volumes create data --size 1
# fly.toml 加 [mounts] source="data" destination="/app"
fly deploy
```
**持久化**：上面的 volume 就是持久磁碟；沒掛 volume 時資料會隨重新部署重置。

### 一般 VPS（pm2 / systemd）
```bash
# pm2
npm i -g pm2
pm2 start server.js --name haoke-ordering
pm2 save && pm2 startup
```
前面再用 Nginx/Caddy 反向代理到 `localhost:3000` 並上 HTTPS（QR Code 需要 https 網址客人掃起來才順）。
systemd 也可以：`ExecStart=/usr/bin/node /path/to/haoke-ordering/server.js`，`Environment=PORT=3000`，`Restart=always`。

## 資料與注意事項

- 所有資料存在同目錄的 `data.json`（第一次啟動會用 `menu-seed.json` 的 60 道三語菜單初始化）。
- **雲端主機若是暫時檔案系統（ephemeral），重新部署/重啟後 data.json 會重置**（菜單回到種子、PIN 要重設、訂單消失）。正式營業請務必掛持久磁碟/volume（見上），或定期備份 `data.json`。
- 客人只能用 `?table=1`～`?table=6` 點餐；櫃檯與廚房需 PIN。
- 三端每 4 秒自動同步；廚房新訂單會閃爍並可開聲音提示。
