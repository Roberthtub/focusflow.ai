import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { login, register, requireAuth } from './lib/auth.js';
import { embedTexts } from './lib/gemini.js';
import { answerQuestion } from './lib/rag.js';
import * as V from './lib/videos.js';
import { parseYoutubeId, fetchInfo } from './lib/youtube.js';

const app = express();
app.set('trust proxy', 1); // Render 在反向代理後面,才能取得真實 IP
app.use(express.json({ limit: '100kb' }));
app.use(express.static(fileURLToPath(new URL('./public', import.meta.url))));

const readJson = (f, fallback) => {
  try { return JSON.parse(fs.readFileSync(new URL(f, import.meta.url), 'utf8')); } catch { return fallback; }
};
const course = readJson('./data/course.json', { title: '示範課程', videoId: '', sampleQuestions: [] });
const defaultSegments = readJson('./data/segments.json', { segments: [] }).segments || [];

const SHOW_DEFAULT = process.env.SHOW_DEFAULT_COURSE === '1' && course.videoId && defaultSegments.length > 0; // 預設不顯示固定影片,網站一開始是空的
const MAX_LINKS_PER_DAY = Number(process.env.MAX_LINKS_PER_DAY || 30); // 全站每日 YouTube 連結上限(保護 Gemini 免費額度)
const MAX_Q_LEN = 100;
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB || 150);
const DAILY_LIMIT = { student: 5, teacher: 50 };
const DAILY_UPLOADS = { student: 3, teacher: 10 };
const ALLOWED_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.mp3', '.m4a', '.wav', '.ogg', '.aac']);

// 每日額度(存在記憶體,伺服器重啟會歸零)
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
const makeCounter = () => {
  const m = new Map();
  return { get: (e) => m.get(`${e}:${today()}`) || 0, add: (e) => m.set(`${e}:${today()}`, (m.get(`${e}:${today()}`) || 0) + 1) };
};
const askUsage = makeCounter();
const uploadUsage = makeCounter();

app.get('/health', (_req, res) => res.json({ ok: true, defaultSegments: defaultSegments.length }));

app.post('/api/login', (req, res) => {
  const r = login(req.body?.email, req.body?.password);
  if (r.error) return res.status(r.code).json({ error: r.error });
  res.json(r);
});

// 註冊:同一 IP 每小時最多成功註冊 REG_PER_IP_HOUR 次,避免被亂刷
const REG_PER_IP_HOUR = Number(process.env.REG_PER_IP_HOUR || 40); // 學校 Wi-Fi 的同學共用同一個對外 IP,所以預設放寬
const regHits = new Map();
app.post('/api/register', (req, res) => {
  const now = Date.now();
  const hits = (regHits.get(req.ip) || []).filter((t) => now - t < 3600_000);
  if (hits.length >= REG_PER_IP_HOUR) return res.status(429).json({ error: '這個網路位置註冊太頻繁,請稍後再試' });
  const r = register(req.body || {});
  if (r.error) return res.status(r.code).json({ error: r.error });
  hits.push(now); regHits.set(req.ip, hits); // 只計算成功的註冊,輸入錯誤不算
  res.json(r);
});

/* ---------- 課程 / 影片 ---------- */
const defaultMeta = () => ({
  id: 'default', type: 'youtube', title: course.title, description: course.description || '',
  videoId: course.videoId, status: 'ready', segmentCount: defaultSegments.length,
});

app.get('/api/me', requireAuth(), (req, res) => {
  const role = req.user.role;
  res.json({
    quota: { limit: DAILY_LIMIT[role], used: askUsage.get(req.user.email) },
    uploads: { limit: DAILY_UPLOADS[role], used: uploadUsage.get(req.user.email), maxMB: MAX_UPLOAD_MB, maxMin: V.LIMITS.maxDurationSec / 60, maxVideos: V.LIMITS.maxPerUser },
  });
});

app.get('/api/videos', requireAuth(), (req, res) => {
  res.json([...(SHOW_DEFAULT ? [defaultMeta()] : []), ...V.listFor(req.user.email).map(V.publicMeta)]);
});

function ownedVideo(req, res) {
  const m = V.getMeta(req.params.id);
  if (!m || m.owner !== req.user.email) { res.status(404).json({ error: '找不到這支影片' }); return null; }
  return m;
}
const brief = ({ id, start, end, text }) => ({ id, start, end, text });

app.get('/api/videos/:id', requireAuth(), (req, res) => {
  if (req.params.id === 'default' && SHOW_DEFAULT) {
    return res.json({ ...defaultMeta(), segments: defaultSegments.map(brief), suggested: (course.sampleQuestions || []).map((q) => ({ q })) });
  }
  const m = ownedVideo(req, res);
  if (!m) return;
  const out = V.publicMeta(m);
  if (m.status === 'ready') out.segments = V.getSegments(m.id).map(brief);
  res.json(out);
});

app.get('/api/videos/:id/file', requireAuth(), (req, res) => {
  const m = ownedVideo(req, res);
  if (!m) return;
  const f = V.sourcePath(m);
  if (!fs.existsSync(f)) return res.status(404).json({ error: '影片檔已不存在' });
  res.sendFile(f); // 支援 Range,可拖曳與跳轉播放
});

app.delete('/api/videos/:id', requireAuth(), (req, res) => {
  const m = ownedVideo(req, res);
  if (!m) return;
  V.deleteVideo(m.id);
  res.json({ ok: true });
});

/* ---------- 貼上 YouTube 連結 ---------- */
let linksToday = { day: '', n: 0 };
app.post('/api/videos/youtube', requireAuth(), async (req, res) => {
  const role = req.user.role;
  const id = parseYoutubeId(req.body?.url);
  if (!id) return res.status(400).json({ error: '這不是有效的 YouTube 連結,請貼上類似 https://www.youtube.com/watch?v=... 的網址' });

  const exist = V.findYoutube(req.user.email, id);
  if (exist) return res.json({ id: exist.id, existing: true }); // 同一支影片不重複處理

  if (uploadUsage.get(req.user.email) >= DAILY_UPLOADS[role]) {
    return res.status(429).json({ error: `今天新增影片的次數(${DAILY_UPLOADS[role]} 次)已用完` });
  }
  if (V.countFor(req.user.email) >= V.LIMITS.maxPerUser) {
    return res.status(400).json({ error: `最多保留 ${V.LIMITS.maxPerUser} 支影片,請先刪除舊的` });
  }
  if (linksToday.day !== today()) linksToday = { day: today(), n: 0 };
  if (linksToday.n >= MAX_LINKS_PER_DAY) return res.status(429).json({ error: '今天全站的 YouTube 影片處理額度已滿,請明天再試' });

  let info;
  try { info = await fetchInfo(id); } catch (e) { return res.status(400).json({ error: e.message }); }
  const title = String(req.body?.title || '').trim().slice(0, 60) || info?.title || `YouTube 影片 ${id}`;
  const m = V.createVideo({ id: V.newId(), owner: req.user.email, title, source: 'youtube', youtubeId: id, author: info?.author || '' });
  uploadUsage.add(req.user.email);
  linksToday.n++;
  V.enqueue(m.id);
  res.json({ id: m.id });
});

/* ---------- 上傳 ---------- */
const extOf = (name) => path.extname(String(name || '')).toLowerCase();
const fixName = (n) => { try { return Buffer.from(n, 'latin1').toString('utf8'); } catch { return n; } };

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _f, cb) => { const d = V.videoDir(req.vid); fs.mkdirSync(d, { recursive: true }); cb(null, d); },
    filename: (_req, file, cb) => cb(null, 'source' + extOf(file.originalname)),
  }),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => cb(ALLOWED_EXT.has(extOf(file.originalname)) ? null : new Error('BAD_TYPE'), ALLOWED_EXT.has(extOf(file.originalname))),
});

app.post('/api/videos', requireAuth(), (req, res) => {
  const role = req.user.role;
  if (uploadUsage.get(req.user.email) >= DAILY_UPLOADS[role]) {
    return res.status(429).json({ error: `今天的上傳次數(${DAILY_UPLOADS[role]} 次)已用完` });
  }
  if (V.countFor(req.user.email) >= V.LIMITS.maxPerUser) {
    return res.status(400).json({ error: `最多保留 ${V.LIMITS.maxPerUser} 支影片,請先刪除舊的` });
  }
  req.vid = V.newId();
  upload.single('file')(req, res, (err) => {
    const cleanup = () => fs.rmSync(V.videoDir(req.vid), { recursive: true, force: true });
    if (err) {
      cleanup();
      const msg = err.message === 'BAD_TYPE' ? '不支援的檔案格式,請上傳 MP4、MOV、WebM、MP3、M4A 等影音檔'
        : err.code === 'LIMIT_FILE_SIZE' ? `檔案太大,上限 ${MAX_UPLOAD_MB} MB` : '上傳失敗,請重試';
      return res.status(400).json({ error: msg });
    }
    if (!req.file) { cleanup(); return res.status(400).json({ error: '請選擇要上傳的檔案' }); }
    const original = fixName(req.file.originalname);
    const title = String(req.body?.title || '').trim().slice(0, 60) || path.basename(original, extOf(original));
    const m = V.createVideo({ id: req.vid, owner: req.user.email, title, ext: extOf(original) });
    uploadUsage.add(req.user.email);
    V.enqueue(m.id);
    res.json({ id: m.id });
  });
});

/* ---------- 問答 ---------- */
app.post('/api/ask', requireAuth(), async (req, res) => {
  const question = String(req.body?.question || '').trim();
  const videoId = String(req.body?.videoId || 'default');
  if (!question) return res.status(400).json({ error: '請輸入問題' });
  if (question.length > MAX_Q_LEN) return res.status(400).json({ error: `問題請在 ${MAX_Q_LEN} 字以內` });

  let segments;
  if (videoId === 'default' && SHOW_DEFAULT) segments = defaultSegments;
  else {
    const m = V.getMeta(videoId);
    if (!m || m.owner !== req.user.email) return res.status(404).json({ error: '找不到這支影片' });
    if (m.status !== 'ready') return res.status(409).json({ error: '這支影片還在處理中' });
    segments = V.getSegments(videoId);
  }

  const limit = DAILY_LIMIT[req.user.role];
  if (askUsage.get(req.user.email) >= limit) {
    return res.json({ status: 'limit', answer: `你今天的提問次數(${limit} 次)已用完,明天再來吧。`, sources: [] });
  }
  if (!segments.length) {
    return res.json({ status: 'insufficient', answer: '這支影片尚未有任何逐字稿內容,請聯絡授課教師。', sources: [] });
  }

  try {
    const [qVec] = await embedTexts([question]);
    const r = await answerQuestion(segments, question, qVec);
    askUsage.add(req.user.email);
    res.json({ ...r, quota: { limit, used: askUsage.get(req.user.email) } });
  } catch (e) {
    console.error('[ask] 失敗:', e.message);
    res.status(502).json({ error: 'AI 服務暫時無法回應,請稍後再試(不會扣除你的提問次數)' });
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`FocusFlow AI 已啟動:http://localhost:${port}(預設課程 ${defaultSegments.length} 個片段)`));
