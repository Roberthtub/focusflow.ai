// 檢查 API 金鑰、向量化、生成模型是否正常。用法:npm run check
import { embedTexts, generate, listGenModels } from '../lib/gemini.js';
try {
  const [v] = await embedTexts(['測試']);
  console.log('✔ 向量化正常(維度', v.length + ')');
} catch (e) {
  console.error('✘ 向量化失敗:', e.message);
  process.exit(1);
}
try {
  const t = await generate('你是助手,用繁體中文回答。', '請只回答:OK');
  console.log('✔ 生成模型正常,回覆:', t.slice(0, 30));
} catch (e) {
  console.error('✘ 生成失敗:', e.message);
  try {
    const names = await listGenModels();
    console.log('\n這把金鑰可用的 Gemini 模型有:\n' + names.join('\n'));
    console.log('\n請從上面挑一個名字(建議選有 flash 的),在 .env 加一行 GEN_MODEL=模型名稱,再重新執行 npm run check');
  } catch (e2) {
    console.error('也無法列出模型:', e2.message);
  }
  process.exit(1);
}
