// Gemini REST API 封裝:向量化(embedding)與回答生成
const BASE = process.env.GEMINI_BASE || 'https://generativelanguage.googleapis.com/v1beta';
export const EMBED_MODEL = process.env.EMBED_MODEL || 'gemini-embedding-001';
const EMBED_DIM = 768;

// 依序嘗試的生成模型;第一個是你在 .env 指定的(若有)
const GEN_CANDIDATES = [
  process.env.GEN_MODEL,
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.1-flash-lite',
].filter(Boolean);
let workingModel = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function apiKey() {
  const k = process.env.GEMINI_API_KEY;
  if (!k) throw new Error('缺少 GEMINI_API_KEY,請檢查 .env(本機)或 Render 的環境變數');
  return k;
}

async function post(path, body, tries = 3) {
  for (let i = 0; i < tries; i++) {
    const res = await fetch(`${BASE}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey() },
      body: JSON.stringify(body),
    });
    if (res.ok) return res.json();
    const text = await res.text();
    if (res.status === 429 && i < tries - 1) {
      await sleep(3000 * (i + 1));
      continue;
    }
    const err = new Error(`Gemini API ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
}

export async function embedTexts(texts, batchSize = 20) {
  const out = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    const chunk = texts.slice(i, i + batchSize);
    const requests = chunk.map((t) => ({
      model: `models/${EMBED_MODEL}`,
      content: { parts: [{ text: t }] },
      outputDimensionality: EMBED_DIM,
    }));
    const data = await post(`models/${EMBED_MODEL}:batchEmbedContents`, { requests });
    out.push(...data.embeddings.map((e) => e.values));
    if (i + batchSize < texts.length) await sleep(600);
  }
  return out;
}

export async function generate(system, prompt) {
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { maxOutputTokens: 2048 },
  };
  const candidates = workingModel ? [workingModel] : GEN_CANDIDATES;
  let lastErr;
  for (const model of candidates) {
    try {
      const data = await post(`models/${model}:generateContent`, body, 2);
      const parts = data.candidates?.[0]?.content?.parts || [];
      const text = parts.filter((p) => !p.thought).map((p) => p.text || '').join('').trim();
      if (!text) throw Object.assign(new Error('模型沒有回傳文字'), { status: 0 });
      workingModel = model;
      return text;
    } catch (e) {
      lastErr = e;
      workingModel = null;
      // 模型不存在、不可用或額度用完 → 換下一個;金鑰問題(401/403)直接中止
      if (e.status === 401 || e.status === 403) throw e;
    }
  }
  throw lastErr;
}

export function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}
