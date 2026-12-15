# FocusFlow AI

教學影片 AI 問答系統:學生用自然語言提問,系統從課程影片的逐字稿中找出最相關的片段,生成回答,並附上可一鍵跳轉的影片時間點(timestamp)。教材中找不到依據時會明確拒答,不編造內容。

## 功能
- **貼上 YouTube 連結,AI 自動轉逐字稿**:網站一開始是空的;使用者貼上公開的 YouTube 教學影片連結,系統讓 Gemini 直接聆聽影片、聽寫成帶時間點的逐字稿(不需下載影片),完成後顯示影片、逐字稿與建議問題
- 逐字稿中空白過久的時段會標示「可能漏聽」,可點選跳過去確認
- **自助註冊**:任何人可用 Email 註冊學生帳號(密碼以 scrypt 加鹽雜湊保存;同一 IP 每小時最多成功註冊 40 次(可用 `REG_PER_IP_HOUR` 調整));每位使用者有獨立的提問額度與影片清單
- **上傳自己的影片**:系統用 ffmpeg 抽出音訊,交給 Gemini 聽寫成帶時間點的逐字稿,切段向量化,並自動設計 5 個建議問題、預先產生答案
- 逐字稿面板:播放時自動高亮目前段落,點擊任一句跳到該時間點,可下載 .txt
- 回答的來源片段可一鍵跳轉影片,並在逐字稿中標出對應段落

- 學生/教師登入(密碼以雜湊保存、連續失敗 5 次鎖定 15 分鐘、HMAC 簽章 token)
- YouTube 課程影片嵌入播放
- RAG 問答:逐字稿切段 → Gemini Embedding 向量化 → 餘弦相似度檢索 → Gemini 生成回答
- 回答附來源片段與時間點,點擊後影片跳到該秒數
- 檢索相似度低於門檻或模型判斷資料不足時,回覆「資料不足以回答」
- 每日提問次數限制(學生 5 次)
- 教師可檢視已處理的影片片段

## YouTube 連結的處理流程
```
貼連結 → 解析影片 ID、確認影片可用(oEmbed)→ 每 10 分鐘為一個視窗,Gemini 直接聆聽影片並聽寫(JSON:MM:SS + 文字)
      → 切段 + Embedding → 產生 5 個建議問題 → 以 RAG 預先作答
```
限制:僅限**公開**影片;單支 30 分鐘內;Gemini 免費方案每天最多處理 8 小時 YouTube 影片(全站共用,另設每日 30 支上限,可用 `MAX_LINKS_PER_DAY` 調整)。
聲音很小的片段可能被漏聽;檔案上傳流程會先用 ffmpeg 自動拉高音量(dynaudnorm)再聽寫。
預設不顯示固定課程;若要顯示 `data/course.json` 設定的課程,設定環境變數 `SHOW_DEFAULT_COURSE=1`。

## 上傳影片的處理流程
```
上傳 → ffmpeg 抽音訊(單聲道 32kbps,每 8 分鐘切一段)
     → Gemini 聽寫(JSON:MM:SS + 文字)→ 加上各段起始偏移
     → 切段 + Embedding → 產生 5 個建議問題 → 以 RAG 預先作答
```
限制(可用環境變數調整):每支 150 MB / 30 分鐘、學生每日上傳 3 次、每人最多保留 5 支。
注意:免費主機的磁碟是暫時性的,服務重啟或休眠後,上傳的影片可能消失;預設課程(寫在 repo 內)不受影響。

## 技術
Node.js + Express、multer、ffmpeg-static、原生 HTML/JS、Google Gemini API(`gemini-embedding-001` + Gemini Flash)、YouTube IFrame API。

## 本機執行
```bash
npm install
copy .env.example .env      # 然後用編輯器打開 .env,填入 GEMINI_API_KEY 與 SESSION_SECRET
npm run check               # 檢查金鑰與模型是否正常
npm run dev                 # 開啟 http://localhost:3000
```

## 匯入影片內容
1. 編輯 `data/course.json`:填入課程名稱與 YouTube `videoId`(網址 `v=` 後面那串)。
2. 把轉錄稿貼進 `data/transcript.txt`(支援 YouTube 直接複製的格式、SRT、VTT)。
3. 執行 `npm run ingest`,會產生 `data/segments.json`(已含向量)。
4. 把 `data/segments.json` 一起 commit,部署後即可使用。

轉錄稿格式範例(`data/transcript.sample.txt`):
```
0:00
大家好,今天我們要介紹資料庫的正規化。
0:06
正規化的目的,是減少資料重複……
```

## 部署(Render)
- New → Web Service → 連結此 GitHub repo
- Build Command:`npm install`;Start Command:`npm start`
- 環境變數:`GEMINI_API_KEY`、`SESSION_SECRET`

## 示範帳號(僅供展示)
| 角色 | Email | 密碼 |
|---|---|---|
| 學生 | student@demo.com | student123 |
| 教師 | teacher@demo.com | teacher123 |

## 專案結構
```
server.js          後端 API(登入、問答、額度)
lib/gemini.js      Gemini 向量化與生成、餘弦相似度
lib/transcript.js  逐字稿解析與切段
lib/auth.js        登入與 token
scripts/ingest.js  離線處理:逐字稿 → 片段 → 向量
public/index.html  前端
data/              課程設定、帳號、處理好的片段
```

## 設計取捨
免費主機無法負擔語音轉文字,因此逐字稿於部署前離線匯入;片段向量存成 JSON、啟動時載入記憶體做相似度比對,適合單一課程的展示規模。
