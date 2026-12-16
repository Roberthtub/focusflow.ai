// 檢索增強問答:找出最相關片段 → 生成有引用的回答;資料不足時拒答
import { embedTexts, generate, cosine } from './gemini.js';

export const MIN_SCORE = Number(process.env.MIN_SCORE || 0.4);
const TOP_K = 5;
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
    '你是課程助教,學生正在看一支教學影片。下面的「教材片段」是影片逐字稿中和問題最相關的部分。' +
    '請用繁體中文,簡潔清楚地回答,並遵守以下規則:' +
    '1. 優先根據教材片段回答,引用到哪個片段,就在句尾標註編號,例如 [1] 或 [2][3]。' +
    '2. 如果片段只有部分提到、或只是間接相關,請先說明影片中講到了什麼(附上編號),再清楚告訴學生「影片沒有直接說明這一點」。' +
    '3. 如果問題和影片主題相關,但片段沒有足夠細節,可以用一兩句通用知識補充,但必須獨立成一段,並以「補充說明(非影片內容):」開頭,補充內容不要標註編號。' +
    '4. 只有當問題和影片內容完全無關時,才不要回答,只輸出 [[NO_ANSWER]]。';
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
