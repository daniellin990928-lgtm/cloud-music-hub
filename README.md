# Cloud Music Hub

專為個人打造的高音質雲端音樂串流網站，支援 **FLAC / M4A / MP3 / WAV / OGG** 上傳自動歸檔、**LRC 同步動態歌詞**、以及**雙重動態島（網頁懸浮動態島 + iOS Media Session 系統動態島 / 鎖定畫面控制）**。

可免費部署於 **Vercel** 並搭配 **Cloudflare R2**（每月免費 10 GB 儲存空間且聽歌免流量費）。

## 主要功能

- **多格式上傳與自動歸檔**：拖曳上傳 FLAC、M4A、MP3 等檔案，自動讀取內嵌歌名、歌手、專輯、封面與歌詞標籤，依「專輯」與「歌手」自動分類。
- **同步歌詞（LRC）**：
  - 支援讀取音檔內嵌歌詞
  - 上傳時若同時拖曳同名 `.lrc` 檔會自動配對
  - 內建全螢幕卡拉 OK 式捲動歌詞，點擊任一句可直接跳轉進度，並可隨時線上編輯或匯入 `.lrc`
- **雙重動態島支援**：
  - **網頁頂部靈動島**：支援收合膠囊（顯示封面、即時歌詞、跳動音階）與展開面板
  - **iOS 系統動態島 & 鎖定畫面**：完整實作瀏覽器 `Media Session API`（含封面、進度條、上一首/下一首/快轉），在 iPhone Safari 或加入主畫面（PWA）背景播放時會自動顯示於系統動態島與鎖定畫面。
- **突破 Vercel 4.5 MB 上傳限制**：透過 Presigned URL 由瀏覽器**直傳 Cloudflare R2**，40–80 MB 的無損 FLAC 也能順暢上傳。

---

## 部署步驟（Vercel + Cloudflare R2）

### 1. 建立 Cloudflare R2 儲存桶（10 GB 免費）
1. 登入 [Cloudflare Dashboard](https://dash.cloudflare.com/) → 左側選單進入 **R2 Object Storage** → **Create bucket**（例如命名為 `cloud-music-hub`）。
2. 進入該 Bucket 的 **Settings** → **CORS Policy** → **Add CORS policy**，貼上以下設定（允許你的 Vercel 網址直接上傳與串流）：
   ```json
   [
     {
       "AllowedOrigins": ["*"],
       "AllowedMethods": ["GET", "PUT", "HEAD"],
       "AllowedHeaders": ["*"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```
3. 回到 R2 總覽頁右上角點擊 **Manage R2 API Tokens** → **Create API Token**，權限選擇 **Object Read & Write**，記下：
   - `Account ID`
   - `Access Key ID`
   - `Secret Access Key`

### 2. 部署到 Vercel
1. 前往 [Vercel](https://vercel.com/) → **Add New Project** → 匯入你的 `daniellin990928-lgtm/cloud-music-hub` Repo。
2. 在 **Environment Variables** 填入：
   - `R2_ACCOUNT_ID`
   - `R2_ACCESS_KEY_ID`
   - `R2_SECRET_ACCESS_KEY`
   - `R2_BUCKET_NAME`
   - `ADMIN_PASSWORD`（選填，建議設定一組密碼保護上傳與刪除權限）
3. 點擊 **Deploy**，部署完成即可使用！

### 3. 本機開發測試
若尚未設定 R2 環境變數，本機執行 `npm run dev` 會自動啟用**本機測試模式**（檔案暫存於 `.local-music-hub/`）：
```bash
npm install
npm run dev
```
