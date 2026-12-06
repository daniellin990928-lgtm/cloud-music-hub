# Cloud Music Hub

專為個人打造的高音質雲端音樂串流網站，支援 **FLAC / M4A / MP3 / WAV / OGG**、**LRC 同步動態歌詞**、以及**雙重動態島（網頁懸浮動態島 + iOS Media Session 系統動態島 / 鎖定畫面控制）**。

**完全免信用卡！** 直接串接你現有的 **Google 雲端硬碟（15 GB 免費）** 唯讀串流，或選用 Cloudflare R2，一鍵部署於 **Vercel**。

## 主要功能

- **直接串接 Google 雲端硬碟（唯讀、免信用卡）**：
  - 把 FLAC / M4A / MP3 和 `.lrc` 歌詞直接丟進 Google Drive 資料夾即可（可依 `歌手/專輯/歌名` 建子資料夾）。
  - 網站自動掃描歸檔、讀取音檔內嵌封面與歌詞、自動配對同名 `.lrc` 檔，並支援 HTTP Range 拖曳進度串流。
- **同步歌詞（LRC）**：
  - 內建全螢幕卡拉 OK 式捲動歌詞，點擊任一句可直接跳轉播放進度。
- **雙重動態島支援**：
  - **網頁頂部靈動島**：收合時顯示封面、跳動音階與即時歌詞；點擊展開可調整進度與切歌。
  - **iOS 系統動態島 & 鎖定畫面**：完整實作 `Media Session API`，在 iPhone Safari 或加入主畫面（PWA）背景播放時自動顯示於系統動態島與鎖定畫面。

---

## 部署步驟（Vercel + Google 雲端硬碟，完全免信用卡）

### 1. 準備 Google 雲端硬碟音樂資料夾
1. 在你的 Google Drive 建立一個資料夾（例如 `My Music`），把音樂（FLAC / M4A / MP3）與同名 `.lrc` 歌詞丟進去（也可以建子資料夾分類，例如 `周杰倫/范特西/愛在西元前.flac`）。
2. 對該資料夾按右鍵 → **共用** → 將一般存取權改為 **「知道連結的人均可檢視」**（僅供讀取，別人不知道資料夾 ID 也找不到）。
3. 打開該資料夾，複製瀏覽器網址列 `https://drive.google.com/drive/folders/這一段就是FOLDER_ID`。

### 2. 取得免費 Google Drive API Key（不需信用卡）
1. 前往 [Google Cloud Console](https://console.cloud.google.com/)，建立一個新專案（完全免費，不會要求輸入信用卡）。
2. 左側選單 → **API 和服務** → **程式庫** → 搜尋 **Google Drive API** → 點擊 **啟用**。
3. 左側選單 → **API 和服務** → **憑證** → 點擊上方 **+ 建立憑證** → 選擇 **API 金鑰**，複製這組 `API Key`。

*(進階補充：如果你希望資料夾保持完全私人不開連結，也可以改建一組 Service Account 並把資料夾「共用給該 Service Account Email（檢視者）」，然後把 JSON 內容填入 `GOOGLE_SERVICE_ACCOUNT_JSON`。)*

### 3. 部署到 Vercel
1. 前往 [Vercel](https://vercel.com/) → **Add New Project** → 匯入你的 `daniellin990928-lgtm/cloud-music-hub` Repo。
2. 在 **Environment Variables** 填入：
   - `GOOGLE_DRIVE_FOLDER_ID` = 你的資料夾 ID
   - `GOOGLE_DRIVE_API_KEY` = 你的 Google API Key
3. 點擊 **Deploy**，部署完成就能隨時連上網聽歌！
