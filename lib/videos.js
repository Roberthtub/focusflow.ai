// 使用者上傳影片:儲存、背景處理流程(抽音訊 → AI 聽寫逐字稿 → 切段向量化 → 產生建議問題與答案)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { STORAGE } from './paths.js';
import { embedTexts, generateJson, sleep } from './gemini.js';
import { chunkEntries } from './transcript.js';
import { answerQuestion, fmt } from './rag.js';
import { getDuration, extractChunks } from './media.js';
import { watchUrl, fetchDuration } from './youtube.js';
import { addPunctuation } from './punctuate.js';

export { STORAGE };
const VDIR = path.join(STORAGE, 'videos');
fs.mkdirSync(VDIR, { recursive: true });

export const LIMITS = {
  maxDurationSec: Number(process.env.MAX_DURATION_MIN || 30) * 60,
  chunkSec: Number(process.env.CHUNK_SEC || 480), // 每 8 分鐘音訊送一次給 AI,時間點較準也較不易逾時
  maxPerUser: Number(process.env.MAX_VIDEOS_PER_USER || 5),
};

const metas = new Map();
const segCache = new Map();

export const newId = () => crypto.randomBytes(6).toString('hex');
export const videoDir = (id) => path.join(VDIR, id);
const metaFile = (id) => path.join(videoDir(id), 'meta.json');
export const sourcePath = (m) => path.join(videoDir(m.id), 'source' + m.ext);

function saveMeta(m) {
  fs.mkdirSync(videoDir(m.id), { recursive: true });
  fs.writeFileSync(metaFile(m.id), JSON.stringify(m));
}

// 啟動時載入已存在的影片;處理到一半被中斷的標記為失敗
for (const id of fs.existsSync(VDIR) ? fs.readdirSync(VDIR) : []) {
  try {
    const m = JSON.parse(fs.readFileSync(metaFile(id), 'utf8'));
    if (m.status !== 'ready' && m.status !== 'error') {
      m.status = 'error';
      m.message = '伺服器重新啟動,處理被中斷,請重新上傳';
      saveMeta(m);
    }
    metas.set(m.id, m);
  } catch { /* 忽略壞掉的資料夾 */ }
}

export const getMeta = (id) => metas.get(id);
export const listFor = (email) => [...metas.values()].filter((m) => m.owner === email).sort((a, b) => b.createdAt - a.createdAt);
export const countFor = (email) => listFor(email).length;

export function createVideo({ id, owner, title, ext = '', source = 'file', youtubeId = '', author = '' }) {
  const m = { id, owner, title, ext, source, youtubeId, author, status: 'queued', stage: 'queued', pct: 0, message: '排隊中…', duration: 0, createdAt: Date.now(), suggested: [], segmentCount: 0 };
  metas.set(id, m);
  saveMeta(m);
  return m;
}

export const findYoutube = (email, youtubeId) => listFor(email).find((m) => m.source === 'youtube' && m.youtubeId === youtubeId && m.status !== 'error');

export function getSegments(id) {
  if (segCache.has(id)) return segCache.get(id);
  try {
    const { segments } = JSON.parse(fs.readFileSync(path.join(videoDir(id), 'segments.json'), 'utf8'));
    segCache.set(id, segments);
    return segments;
  } catch { return []; }
}

export function deleteVideo(id) {
  metas.delete(id);
  segCache.delete(id);
  fs.rmSync(videoDir(id), { recursive: true, force: true });
}

// 找出逐字稿中空白過久的時段(可能是沒人說話,也可能是聲音太小沒聽到)
export function findGaps(entries, duration, minGap = 60) {
  const gaps = [];
  for (let i = 0; i < entries.length - 1; i++) {
    if (entries[i + 1].start - entries[i].start > minGap) gaps.push({ from: entries[i].start + 10, to: entries[i + 1].start });
  }
  const last = entries[entries.length - 1];
  if (last && duration && duration - last.start > minGap) gaps.push({ from: last.start + 10, to: duration });
  return gaps.sort((a, b) => (b.to - b.from) - (a.to - a.from)).slice(0, 5).sort((a, b) => a.from - b.from);
}

export function publicMeta(m) {
  const { owner, ...rest } = m;
  return m.source === 'youtube'
    ? { ...rest, type: 'youtube', videoId: m.youtubeId, description: m.author ? `YouTube · ${m.author}` : 'YouTube 影片' }
    : { ...rest, type: 'upload' };
}

/* ---------- 背景處理(一次只處理一支,保護免費主機資源與 API 額度) ---------- */
let chain = Promise.resolve();
export const enqueue = (id) => { chain = chain.then(() => processVideo(id)).catch(() => {}); };

function update(m, patch) {
  Object.assign(m, patch);
  saveMeta(m);
}

async function processVideo(id) {
  const m = metas.get(id);
  if (!m) return;
  const dir = videoDir(id);
  try {
    let entries = m.source === 'youtube' ? await transcribeYoutube(m) : await transcribeFile(m, dir);
    if (!entries.length) throw new Error('沒有偵測到人聲內容,無法產生逐字稿');

    update(m, { stage: 'index', pct: 67, message: '檢查並補上標點符號…' });
    entries = await addPunctuation(entries);

    update(m, { stage: 'index', pct: 70, message: '切段並建立語意索引…' });
    m.gaps = findGaps(entries, m.duration);
    const segments = chunkEntries(entries);
    const vectors = await embedTexts(segments.map((s) => s.text));
    const withVec = segments.map((s, i) => ({ ...s, embedding: vectors[i].map((v) => Math.round(v * 1e5) / 1e5) }));
    fs.writeFileSync(path.join(dir, 'segments.json'), JSON.stringify({ segments: withVec }));
    segCache.set(id, withVec);
    m.segmentCount = withVec.length;

    update(m, { stage: 'suggest', pct: 80, message: 'AI 正在設計建議問題並預先產生答案…' });
    const suggested = await makeSuggestions(withVec, (n, total) => update(m, { pct: 80 + Math.round((18 * n) / total), message: `預先產生建議問題的答案(${n}/${total})…` }));
    update(m, { status: 'ready', stage: 'ready', pct: 100, message: '完成', suggested });
  } catch (e) {
    console.error(`[video ${id}] 處理失敗:`, e.message);
    update(m, { status: 'error', stage: 'error', message: friendlyError(e, m.source) });
  } finally {
    fs.rmSync(path.join(dir, 'audio'), { recursive: true, force: true });
  }
}

/* ---------- 來源 A:上傳的檔案(ffmpeg 抽音訊 → 分段聽寫) ---------- */
async function transcribeFile(m, dir) {
  update(m, { status: 'processing', stage: 'extract', pct: 5, message: '讀取影片並抽出音訊…' });
  const duration = await getDuration(sourcePath(m));
  if (duration > LIMITS.maxDurationSec) {
    throw new Error(`影片長度約 ${Math.round(duration / 60)} 分鐘,超過上限 ${Math.round(LIMITS.maxDurationSec / 60)} 分鐘`);
  }
  m.duration = duration;
  const chunks = await extractChunks(sourcePath(m), path.join(dir, 'audio'), LIMITS.chunkSec);
  const entries = [];
  for (let i = 0; i < chunks.length; i++) {
    update(m, { stage: 'transcribe', pct: Math.round(10 + (55 * i) / chunks.length), message: `AI 正在聽寫逐字稿(${i + 1}/${chunks.length})…` });
    const len = duration ? Math.min(LIMITS.chunkSec, duration - i * LIMITS.chunkSec) : LIMITS.chunkSec;
    const items = await transcribeChunk(chunks[i], len);
    entries.push(...items.map((it) => ({ start: it.start + i * LIMITS.chunkSec, text: it.text })));
    await sleep(500);
  }
  return entries;
}

/* ---------- 來源 B:YouTube 連結(Gemini 直接讀取公開影片,不需下載) ---------- */
const YT_WINDOW = Number(process.env.YT_WINDOW_SEC || 600); // 每 10 分鐘為一個聽寫視窗(以提示詞指定範圍;不使用 videoMetadata 剪輯)
async function transcribeYoutube(m) {
  update(m, { status: 'processing', stage: 'extract', pct: 5, message: '確認影片資訊…' });
  const dur = await fetchDuration(m.youtubeId);
  if (dur) {
    m.duration = dur;
    if (dur > LIMITS.maxDurationSec) throw new Error(`影片長度約 ${Math.round(dur / 60)} 分鐘,超過上限 ${Math.round(LIMITS.maxDurationSec / 60)} 分鐘`);
  }
  const maxWin = Math.ceil(LIMITS.maxDurationSec / YT_WINDOW);
  const entries = [];
  for (let w = 0; w < maxWin; w++) {
    const from = w * YT_WINDOW, to = from + YT_WINDOW;
    if (dur && from >= dur) break;
    update(m, { stage: 'transcribe', pct: Math.round(10 + (55 * w) / maxWin), message: `AI 正在聆聽影片並聽寫逐字稿(${fmt(from)} 起)…` });
    const items = await transcribeYoutubeWindow(watchUrl(m.youtubeId), from, to);
    if (!items.length) break;
    entries.push(...items);
    const lastStart = items[items.length - 1].start;
    if (dur ? to >= dur : lastStart < to - 60) break; // 影片已到結尾
    await sleep(3000);
  }
  return entries;
}

async function transcribeYoutubeWindow(url, from, to) {
  const prompt =
    `請逐字聽寫這支影片從 ${fmt(from)} 到 ${fmt(to)} 這個時間範圍內的語音內容(若影片在此之前就結束,聽寫到結尾為止)。` +
    '保持原語言,中文請用繁體中文。每一句都必須加上全形標點符號（，。、？！），例如「大家好，今天我們要介紹資料庫的正規化。」;不要翻譯、不要摘要、不要描述畫面。' +
    '即使說話聲音很小、有背景雜音或語速很快,也請盡量聽寫,不要因為聲音小就跳過;真的聽不清楚的地方才寫「(聽不清楚)」。請涵蓋整個範圍,不要遺漏。' +
    '輸出 JSON 陣列,每個元素為 {"start": "MM:SS", "text": "..."}:start 是該句在「整支影片」中開始的時間(從影片開頭 00:00 起算的絕對時間,不是相對於這個範圍),text 是該段內容。每個元素約 5 到 20 秒。若這個範圍內沒有人聲,輸出 []。';
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const arr = await generateJson(
        TRANSCRIBE_SYSTEM,
        [{ fileData: { fileUri: url } }, { text: prompt }],
        TRANSCRIBE_SCHEMA,
        { maxOutputTokens: 32768, mediaResolution: 'MEDIA_RESOLUTION_LOW' },
        { timeoutMs: 300000 },
      );
      let last = from;
      return (Array.isArray(arr) ? arr : [])
        .filter((x) => x && typeof x.text === 'string' && x.text.trim())
        .map((x) => ({ start: parseTs(x.start), text: x.text.trim() }))
        .filter((x) => x.start >= from - 3 && x.start <= to + 30) // 丟掉明顯超出範圍(重複或幻覺)的項目
        .map((x) => { const s = Math.max(x.start, last); last = s; return { start: s, text: x.text }; });
    } catch (e) {
      lastErr = e;
      if ([400, 401, 403, 404].includes(e.status)) throw e; // 影片本身有問題,重試也沒用,別浪費額度
      await sleep(3000);
    }
  }
  throw lastErr;
}

function friendlyError(e, source) {
  const t = String(e.message || e);
  if (/API key|API_KEY/i.test(t) || /401/.test(t)) return 'AI 服務金鑰無效,請聯絡管理者';
  if (/429/.test(t)) return 'AI 服務目前額度已滿(請求太頻繁或今日額度用完),請稍後再試';
  if (/abort|timeout|TimeoutError/i.test(t)) return 'AI 服務回應逾時,請稍後再試';
  if (source === 'youtube' && /400|403|INVALID_ARGUMENT|PERMISSION/.test(t)) {
    return 'AI 無法讀取這支 YouTube 影片。請確認它是「公開」影片(私人、未公開或有年齡限制的影片無法處理),或改用上傳檔案';
  }
  if (/403/.test(t)) return 'AI 服務沒有權限,請聯絡管理者';
  return t.slice(0, 200);
}

/* ---------- 聽寫:音訊 → 帶時間點的逐字稿 ---------- */
const TRANSCRIBE_SYSTEM = '你是專業的逐字稿聽寫員。只輸出符合格式的 JSON,不要任何說明。';
const TRANSCRIBE_PROMPT =
  '請逐字聽寫這段音訊的語音內容,保持原語言(中文請用繁體中文)。每一句都必須加上全形標點符號（，。、？！），例如「大家好，今天我們要介紹資料庫的正規化。」;不要翻譯、不要摘要。' +
  '即使說話聲音很小、有背景雜音或語速很快,也請盡量聽寫,不要因為聲音小就跳過;真的聽不清楚的地方才寫「(聽不清楚)」。請涵蓋整個範圍,不要遺漏。' +
  '輸出 JSON 陣列,每個元素為 {"start": "MM:SS", "text": "..."}:' +
  'start 是該句開始的時間,從這段音訊開頭 00:00 起算;text 是該段內容。每個元素約 5 到 20 秒。' +
  '若完全沒有人聲,輸出 []。';
const TRANSCRIBE_SCHEMA = {
  type: 'ARRAY',
  items: { type: 'OBJECT', properties: { start: { type: 'STRING' }, text: { type: 'STRING' } }, required: ['start', 'text'] },
};

export function parseTs(v) {
  if (typeof v === 'number') return v;
  const parts = String(v).trim().split(':').map(Number);
  if (!parts.length || parts.some(Number.isNaN)) return 0;
  return parts.reduce((a, x) => a * 60 + x, 0);
}

async function transcribeChunk(file, chunkLen) {
  const data = fs.readFileSync(file).toString('base64');
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const arr = await generateJson(
        TRANSCRIBE_SYSTEM,
        [{ inlineData: { mimeType: 'audio/mp3', data } }, { text: TRANSCRIBE_PROMPT }],
        TRANSCRIBE_SCHEMA,
        { maxOutputTokens: 16384 },
        { timeoutMs: 150000 },
      );
      let last = 0;
      return (Array.isArray(arr) ? arr : [])
        .filter((x) => x && typeof x.text === 'string' && x.text.trim())
        .map((x) => {
          let s = Math.max(parseTs(x.start), last);
          if (chunkLen) s = Math.min(s, Math.max(0, chunkLen - 0.5));
          last = s;
          return { start: s, text: x.text.trim() };
        });
    } catch (e) {
      lastErr = e;
      if (e.status === 401 || e.status === 403) throw e;
      await sleep(2000);
    }
  }
  throw lastErr;
}

/* ---------- 建議問題 + 預先產生答案 ---------- */
async function makeSuggestions(segments, onProgress) {
  const text = segments.map((s) => `[${fmt(s.start)}] ${s.text}`).join('\n').slice(0, 24000);
  let qs = [];
  try {
    qs = await generateJson(
      '你是課程助教,擅長設計好問題。只輸出 JSON。',
      `以下是一支教學影片的逐字稿。請設計 5 個學生可能想問的問題。要求:每題 30 字以內;答案必須能在逐字稿中找到;盡量涵蓋影片不同段落;不可重複;使用繁體中文。輸出 JSON 字串陣列。\n\n逐字稿:\n${text}`,
      { type: 'ARRAY', items: { type: 'STRING' } },
      { maxOutputTokens: 2048 },
      { timeoutMs: 60000 },
    );
  } catch (e) {
    console.error('[suggest] 產生問題失敗:', e.message);
    return [];
  }
  qs = [...new Set(qs.map((q) => String(q).trim()).filter((q) => q && q.length <= 60))].slice(0, 5);
  if (!qs.length) return [];

  const out = [];
  try {
    const vecs = await embedTexts(qs);
    for (let i = 0; i < qs.length; i++) {
      onProgress?.(i + 1, qs.length);
      try {
        const r = await answerQuestion(segments, qs[i], vecs[i]);
        if (r.status === 'answered') out.push({ q: qs[i], ...r });
      } catch (e) {
        console.error('[suggest] 預先作答失敗:', e.message);
      }
      await sleep(800);
    }
  } catch (e) {
    console.error('[suggest] 向量化失敗:', e.message);
  }
  // 若沒有任何題目成功作答,至少保留問題(點選時再即時回答)
  return out.length ? out : qs.map((q) => ({ q }));
}
