// 逐字稿標點補強:若中文逐字稿幾乎沒有標點(YouTube 自動字幕、或 AI 沒照指示),請 Gemini 只「新增標點」。
// 安全檢查:移除標點與空白後,文字必須和原文完全一致;不一致(代表 AI 改了字)就保留原文。
import { generateJson, sleep } from './gemini.js';

const CJK = /[\u4e00-\u9fff]/g;
const PUNCT = /[，。、！？；：,.!?;:]/g;
const STRIP = /[\s，。、！？；：,.!?;:「」『』（）()…—\-"'“”‘’]/g;
const strip = (s) => String(s).replace(STRIP, '');

export function needsPunctuation(texts) {
  const all = texts.join('');
  const cjk = (all.match(CJK) || []).length;
  if (cjk < 20) return false;
  const p = (all.match(PUNCT) || []).length;
  return p / cjk < 0.03; // 標點少於中文字的 3% → 視為沒有標點
}

const SYSTEM = '你是繁體中文校對員。只輸出 JSON。';
const PROMPT =
  '以下是一段連續口語演講的逐字稿片段,輸入是 JSON 字串陣列。請為每個片段加上適當的全形中文標點符號（，。、？！：；），讓它容易閱讀。' +
  '規則:只能「新增」標點,不可更改、增加、刪除或重排任何文字(錯字也要保留);輸出必須是長度相同、順序相同的 JSON 字串陣列。\n\n';

export async function addPunctuation(entries, { batch = 30, onProgress } = {}) {
  if (!needsPunctuation(entries.map((e) => e.text))) return entries;
  const out = entries.map((e) => ({ ...e }));
  let fixed = 0;
  for (let i = 0; i < out.length; i += batch) {
    const slice = out.slice(i, i + batch).map((e) => e.text);
    try {
      const res = await generateJson(SYSTEM, PROMPT + JSON.stringify(slice), { type: 'ARRAY', items: { type: 'STRING' } }, { maxOutputTokens: 8192 }, { timeoutMs: 90000 });
      if (Array.isArray(res) && res.length === slice.length) {
        res.forEach((t, j) => {
          if (typeof t === 'string' && strip(t) === strip(slice[j])) { out[i + j].text = t.trim(); fixed++; }
        });
      }
    } catch (e) {
      console.error('[punct] 這一批失敗,保留原文:', e.message);
    }
    onProgress?.(Math.min(i + batch, out.length), out.length);
    await sleep(500);
  }
  console.log(`[punct] 已為 ${fixed}/${out.length} 句補上標點`);
  return out;
}
