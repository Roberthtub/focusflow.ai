# FocusFlow AI

教學影片 AI 問答系統:學生用自然語言提問,系統從課程影片的逐字稿中找出最相關的片段,生成回答,並附上可一鍵跳轉的影片時間點(timestamp)。教材中找不到依據時會明確拒答,不編造內容。

## 功能(第 1 層)
- 學生/教師登入(密碼以雜湊保存、連續失敗 5 次鎖定 15 分鐘、HMAC 簽章 token)
- YouTube 課程影片嵌入播放
- RAG 問答:逐字稿切段 → Gemini Embedding 向量化 → 餘弦相似度檢索 → Gemini 生成回答
- 回答附來源片段與時間點,點擊後影片跳到該秒數
- 檢索相似度低於門檻或模型判斷資料不足時,回覆「資料不足以回答」
- 每日提問次數限制(學生 5 次)
- 教師可檢視已處理的影片片段

## 技術
Node.js + Express、原生 HTML/JS、Google Gemini API(`gemini-embedding-001` + Gemini Flash)、YouTube IFrame API。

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
