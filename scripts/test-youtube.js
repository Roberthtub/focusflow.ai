// 實測:讓 Gemini 直接聽一支「公開」YouTube 影片的前 10 分鐘,印出逐字稿的前幾行與時間點
// 用法:node --env-file=.env scripts/test-youtube.js "https://www.youtube.com/watch?v=影片ID"
import { generateJson } from '../lib/gemini.js';

const url = process.argv[2];
const m = url && url.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/);
if (!m) { console.error('請提供 YouTube 網址,例如:node --env-file=.env scripts/test-youtube.js "https://www.youtube.com/watch?v=xxxxxxxxxxx"'); process.exit(1); }
const link = `https://www.youtube.com/watch?v=${m[1]}`;

const toSec = (v) => String(v).split(':').map(Number).reduce((a, x) => a * 60 + x, 0);
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

console.log('影片:', link);
console.log('讓 AI 聆聽並聽寫中(可能需要 30 秒到 2 分鐘,請耐心等)...\n');
const t0 = Date.now();
try {
  const arr = await generateJson(
    '你是專業的逐字稿聽寫員。只輸出符合格式的 JSON,不要任何說明。',
    [
      { fileData: { fileUri: link } },
      { text: '請逐字聽寫這支影片從 0:00 到 10:00 的語音內容(若影片提早結束,聽寫到結尾)。保持原語言,中文請用繁體中文並加上標點,不要翻譯、不要摘要。輸出 JSON 陣列,每個元素為 {"start":"MM:SS","text":"..."},start 是從影片開頭起算的時間,每個元素約 5 到 20 秒。' },
    ],
    { type: 'ARRAY', items: { type: 'OBJECT', properties: { start: { type: 'STRING' }, text: { type: 'STRING' } }, required: ['start', 'text'] } },
    { maxOutputTokens: 32768, mediaResolution: 'MEDIA_RESOLUTION_LOW' },
    { timeoutMs: 300000 },
  );
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  console.log(`✔ 成功!花了 ${secs} 秒,共 ${arr.length} 句。前 12 句:\n`);
  arr.slice(0, 12).forEach((x) => console.log(`[${fmt(toSec(x.start))}] ${x.text}`));
  if (arr.length) console.log(`\n最後一句的時間點:${fmt(toSec(arr[arr.length - 1].start))}`);
  console.log('\n請打開影片,對照幾句話的時間點,看誤差大不大、內容對不對。');
} catch (e) {
  console.error('✘ 失敗:', e.message);
  if (/400|403|INVALID_ARGUMENT|PERMISSION/.test(e.message)) console.error('常見原因:影片不是「公開」(私人/未公開/年齡限制都不行)。請換一支公開的教學影片再試。');
  if (/429/.test(e.message)) console.error('常見原因:免費額度暫時用完,請等一兩分鐘再試。');
  process.exit(1);
}
