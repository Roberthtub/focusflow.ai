// 檢查 API 金鑰、向量化、生成模型是否正常。用法:npm run check
import { embedTexts, generate } from '../lib/gemini.js';
try {
  const [v] = await embedTexts(['測試']);
  console.log('✔ 向量化正常(維度', v.length + ')');
  const t = await generate('你是助手,用繁體中文回答。', '請只回答:OK');
  console.log('✔ 生成模型正常,回覆:', t.slice(0, 30));
} catch (e) {
  console.error('✘ 失敗:', e.message);
  console.error('常見原因:金鑰沒填對、.env 檔名錯誤、模型名稱已更換(可在 .env 設定 GEN_MODEL)');
  process.exit(1);
}
