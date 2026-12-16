// 把 data/transcript.txt 切段、向量化,輸出 data/segments.json
// 用法:npm run ingest
import fs from 'node:fs';
import { parseTranscript, chunkEntries } from '../lib/transcript.js';
import { embedTexts } from '../lib/gemini.js';
import { addPunctuation } from '../lib/punctuate.js';

const file = process.argv[2] || 'data/transcript.txt';
if (!fs.existsSync(file)) {
  console.error(`找不到 ${file}。請把轉錄稿貼進這個檔案(格式見 README)。`);
  process.exit(1);
}
let entries = parseTranscript(fs.readFileSync(file, 'utf8'));
if (!entries.length) {
  console.error('解析不到任何帶時間的文字。請確認轉錄稿有包含時間(例如 0:05)。');
  process.exit(1);
}
entries = await addPunctuation(entries); // 若轉錄稿沒有標點(YouTube 自動字幕),請 AI 補上
const segments = chunkEntries(entries);
console.log(`解析出 ${entries.length} 行 → 切成 ${segments.length} 個片段,開始向量化...`);

const vectors = await embedTexts(segments.map((s) => s.text));
const out = segments.map((s, i) => ({ ...s, embedding: vectors[i].map((v) => Math.round(v * 1e5) / 1e5) }));
fs.writeFileSync('data/segments.json', JSON.stringify({ segments: out }));
console.log(`完成!已寫入 data/segments.json(${out.length} 個片段,每個 ${vectors[0].length} 維)`);
console.log('第 1 個片段預覽:', `[${out[0].start}s] ${out[0].text.slice(0, 40)}...`);
