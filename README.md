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

### 2. 取得 Google 授權（二選一，皆免信用卡）

#### 方式 A：只用 API Key（僅唯讀串流，2 分鐘完成）
1. 前往 [Google Cloud Console](https://console.cloud.google.com/)，建立新專案。
2. 左側選單 → **API 和服務** → **程式庫** → 搜尋 **Google Drive API** → **啟用**。
3. 左側選單 → **API 和服務** → **憑證** → **+ 建立憑證** → **API 金鑰**。
4. 在 Vercel 環境變數填入 `GOOGLE_DRIVE_FOLDER_ID` 與 `GOOGLE_DRIVE_API_KEY`。

#### 方式 B：開啟「網頁直接上傳到 Google Drive」（+ 支援私人資料夾）
1. 在 Google Cloud Console → **API 和服務** → **OAuth 同意畫面**，選擇「外部」，測試使用者加入你的 Gmail。
2. 到 **憑證** → **+ 建立憑證** → **OAuth 用戶端 ID**（類型選「網頁應用程式」），在「已授權的重新導向 URI」加入：
   `https://developers.google.com/oauthplayground`
   記下 `Client ID` 與 `Client Secret`。
3. 前往 [Google OAuth 2.0 Playground](https://developers.google.com/oauthplayground/)：
   - 點擊右上角齒輪圖示，勾選 **Use your own OAuth credentials**，填入剛剛的 `Client ID` 與 `Client Secret`。
   - 左側 Step 1 展開 **Drive API v3**，勾選 `https://www.googleapis.com/auth/drive` → 點擊 **Authorize APIs** 登入你的 Google 帳號授權。
   - Step 2 點擊 **Exchange authorization code for tokens**，複製產生的 **Refresh token**。
4. 在 Vercel 環境變數填入：
   - `GOOGLE_DRIVE_FOLDER_ID`
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `GOOGLE_REFRESH_TOKEN`
   - `ADMIN_PASSWORD`（強烈建議設定一組密碼，避免其他人使用你的上傳功能）

### 3. 部署到 Vercel
1. 前往 [Vercel](https://vercel.com/) → **Add New Project** → 匯入 `daniellin990928-lgtm/cloud-music-hub`。
2. 填入上述環境變數後點擊 **Deploy**，即可隨時在網頁上傳音樂、直傳進你的 Google Drive 並透過動態島與同步歌詞串流收聽！
