// Gemini REST API 封裝:向量化(embedding)、文字/音訊生成、餘弦相似度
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

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function apiKey() {
  const k = process.env.GEMINI_API_KEY;
  if (!k) throw new Error('缺少 GEMINI_API_KEY,請檢查 .env(本機)或 Render 的環境變數');
  return k;
}

async function post(path, body, { tries = 3, timeoutMs = 25000 } = {}) {
  for (let i = 0; i < tries; i++) {
    const res = await fetch(`${BASE}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey() },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs), // 逾時就放棄,避免卡住
    });
    if (res.ok) return res.json();
    const text = await res.text();
    if (res.status === 429 && i < tries - 1) {
      await sleep(4000 * (i + 1));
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

// 通用生成:parts 可包含文字與音訊({ inlineData: { mimeType, data } })
export async function generateParts(system, parts, config = {}, { timeoutMs = 25000 } = {}) {
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts }],
    generationConfig: { maxOutputTokens: 2048, ...config },
  };
  const candidates = workingModel ? [workingModel] : GEN_CANDIDATES;
  let lastErr;
  for (const model of candidates) {
    try {
      console.log(`[gemini] 嘗試模型 ${model} ...`);
      const data = await post(`models/${model}:generateContent`, body, { tries: 2, timeoutMs });
      const ps = data.candidates?.[0]?.content?.parts || [];
      const text = ps.filter((p) => !p.thought).map((p) => p.text || '').join('').trim();
      if (!text) throw Object.assign(new Error('模型沒有回傳文字'), { status: 0 });
      workingModel = model;
      return text;
    } catch (e) {
      lastErr = e;
      workingModel = null;
      console.log(`[gemini] ${model} 失敗:${String(e.message).slice(0, 160)}`);
      // 模型不存在、不可用或額度用完 → 換下一個;金鑰問題(401/403)直接中止
      if (e.status === 401 || e.status === 403) throw e;
    }
  }
  throw lastErr;
}

export const generate = (system, prompt, config) => generateParts(system, [{ text: prompt }], config);

// 要求模型輸出 JSON 並解析(附 schema 可大幅提高穩定度)
export async function generateJson(system, parts, schema, config = {}, opts) {
  const text = await generateParts(
    system,
    Array.isArray(parts) ? parts : [{ text: parts }],
    { responseMimeType: 'application/json', responseSchema: schema, ...config },
    opts,
  );
  const clean = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    return JSON.parse(clean);
  } catch (e) {
    // 輸出太長被截斷時,保留最後一個完整的項目
    const i = clean.lastIndexOf('}');
    if (clean.startsWith('[') && i > 0) return JSON.parse(clean.slice(0, i + 1) + ']');
    throw e;
  }
}

// 列出這把金鑰可用的生成模型(診斷用)
export async function listGenModels() {
  const res = await fetch(`${BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': apiKey() }, signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`列出模型失敗 ${res.status}`);
  const data = await res.json();
  return (data.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent') && /gemini/.test(m.name))
    .map((m) => m.name.replace('models/', ''));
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
