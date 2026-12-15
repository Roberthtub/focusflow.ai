// 檢索增強問答:找出最相關片段 → 生成有引用的回答;資料不足時拒答
import { embedTexts, generate, cosine } from './gemini.js';

export const MIN_SCORE = Number(process.env.MIN_SCORE || 0.55);
const TOP_K = 4;
export const NO_ANSWER = '資料不足以回答這個問題。教材中沒有找到相關內容,請試著換個說法,或詢問授課教師。';

export function fmt(sec) {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const mm = String(m).padStart(2, '0'), rr = String(r).padStart(2, '0');
  return h ? `${h}:${mm}:${rr}` : `${m}:${rr}`;
}

// qVec 可預先算好傳入(批次產生建議問題時用)
export async function answerQuestion(segments, question, qVec) {
  if (!qVec) [qVec] = await embedTexts([question]);
  const ranked = segments
    .map((s) => ({ s, score: cosine(qVec, s.embedding) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, TOP_K);
  console.log(`[rag] "${question.slice(0, 40)}" top=${ranked[0].score.toFixed(3)} (門檻 ${MIN_SCORE})`);

  if (ranked[0].score < MIN_SCORE) return { status: 'insufficient', answer: NO_ANSWER, sources: [] };

  const material = ranked.map((r, i) => `[${i + 1}] (影片 ${fmt(r.s.start)}–${fmt(r.s.end)})\n${r.s.text}`).join('\n\n');
  const system =
    '你是課程助教。只能根據「教材片段」回答學生的問題,使用繁體中文,簡潔清楚。' +
    '回答中引用到哪個片段,就在句尾標註編號,例如 [1] 或 [2][3]。' +
    '如果教材片段無法回答該問題,不要自行補充,只輸出 [[NO_ANSWER]]。';
  const text = await generate(system, `教材片段:\n${material}\n\n學生問題:${question}`);
  if (text.includes('[[NO_ANSWER]]')) return { status: 'insufficient', answer: NO_ANSWER, sources: [] };

  const cited = new Set([...text.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
  const picked = ranked.map((r, i) => ({ ...r, n: i + 1 })).filter((r) => (cited.size ? cited.has(r.n) : r.n <= 2));
  return {
    status: 'answered',
    answer: text,
    sources: picked.map((r) => ({ n: r.n, id: r.s.id, start: r.s.start, end: r.s.end, text: r.s.text, score: Number(r.score.toFixed(3)) })),
  };
}
