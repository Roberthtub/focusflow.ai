import express from 'express';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { login, requireAuth } from './lib/auth.js';
import { embedTexts, generate, cosine } from './lib/gemini.js';

const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.static(new URL('./public', import.meta.url).pathname));

const readJson = (f, fallback) => {
  try { return JSON.parse(fs.readFileSync(new URL(f, import.meta.url), 'utf8')); } catch { return fallback; }
};
const course = readJson('./data/course.json', { title: '示範課程', videoId: '', sampleQuestions: [] });
const { segments = [] } = readJson('./data/segments.json', { segments: [] });

const MIN_SCORE = Number(process.env.MIN_SCORE || 0.55); // 低於此相似度 → 視為教材中沒有答案
const TOP_K = 4;
const MAX_Q_LEN = 100;
const DAILY_LIMIT = { student: 5, teacher: 50 };
const NO_ANSWER = '資料不足以回答這個問題。教材中沒有找到相關內容,請試著換個說法,或詢問授課教師。';

// 每日提問額度(存在記憶體,伺服器重啟會歸零)
const usage = new Map();
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
const usedToday = (email) => usage.get(`${email}:${today()}`) || 0;
const addUsage = (email) => usage.set(`${email}:${today()}`, usedToday(email) + 1);

app.get('/health', (_req, res) => res.json({ ok: true, segments: segments.length }));

app.post('/api/login', (req, res) => {
  const r = login(req.body?.email, req.body?.password);
  if (r.error) return res.status(r.code).json({ error: r.error });
  res.json(r);
});

app.get('/api/course', requireAuth(), (req, res) => {
  res.json({
    title: course.title,
    description: course.description || '',
    videoId: course.videoId,
    sampleQuestions: course.sampleQuestions || [],
    segmentCount: segments.length,
    quota: { limit: DAILY_LIMIT[req.user.role], used: usedToday(req.user.email) },
  });
});

// 教師專用:查看已處理的片段(確認資料有進系統)
app.get('/api/segments', requireAuth(['teacher']), (_req, res) => {
  res.json(segments.map(({ id, start, end, text }) => ({ id, start, end, text })));
});

app.post('/api/ask', requireAuth(), async (req, res) => {
  const question = String(req.body?.question || '').trim();
  if (!question) return res.status(400).json({ error: '請輸入問題' });
  if (question.length > MAX_Q_LEN) return res.status(400).json({ error: `問題請在 ${MAX_Q_LEN} 字以內` });

  const limit = DAILY_LIMIT[req.user.role];
  if (usedToday(req.user.email) >= limit) {
    return res.json({ status: 'limit', answer: `你今天的提問次數(${limit} 次)已用完,明天再來吧。`, sources: [] });
  }
  if (!segments.length) {
    return res.json({ status: 'insufficient', answer: '這門課尚未匯入任何影片內容,請聯絡授課教師。', sources: [] });
  }

  try {
    const [qVec] = await embedTexts([question]);
    const ranked = segments
      .map((s) => ({ s, score: cosine(qVec, s.embedding) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, TOP_K);
    console.log(`[ask] "${question}" top=${ranked[0].score.toFixed(3)} (門檻 ${MIN_SCORE})`);
    addUsage(req.user.email);
    const quota = { limit, used: usedToday(req.user.email) };

    if (ranked[0].score < MIN_SCORE) {
      return res.json({ status: 'insufficient', answer: NO_ANSWER, sources: [], quota });
    }

    const material = ranked
      .map((r, i) => `[${i + 1}] (影片 ${fmt(r.s.start)}–${fmt(r.s.end)})\n${r.s.text}`)
      .join('\n\n');
    const system =
      '你是課程助教。只能根據「教材片段」回答學生的問題,使用繁體中文,簡潔清楚。' +
      '回答中引用到哪個片段,就在句尾標註編號,例如 [1] 或 [2][3]。' +
      '如果教材片段無法回答該問題,不要自行補充,只輸出 [[NO_ANSWER]]。';
    const prompt = `教材片段:\n${material}\n\n學生問題:${question}`;
    const text = await generate(system, prompt);

    if (text.includes('[[NO_ANSWER]]')) {
      return res.json({ status: 'insufficient', answer: NO_ANSWER, sources: [], quota });
    }
    const cited = new Set([...text.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
    const picked = ranked
      .map((r, i) => ({ ...r, n: i + 1 }))
      .filter((r) => (cited.size ? cited.has(r.n) : r.n <= 2));
    res.json({
      status: 'answered',
      answer: text,
      sources: picked.map((r) => ({ n: r.n, id: r.s.id, start: r.s.start, end: r.s.end, text: r.s.text, score: Number(r.score.toFixed(3)) })),
      quota,
    });
  } catch (e) {
    console.error('[ask] 失敗:', e.message);
    res.status(502).json({ error: 'AI 服務暫時無法回應,請稍後再試(不會扣除你的提問次數)' });
  }
});

function fmt(sec) {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const mm = String(m).padStart(2, '0'), rr = String(r).padStart(2, '0');
  return h ? `${h}:${mm}:${rr}` : `${m}:${rr}`;
}

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`FocusFlow AI 已啟動:http://localhost:${port}(已載入 ${segments.length} 個片段)`));
