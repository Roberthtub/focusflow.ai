import { fileURLToPath } from 'node:url';
// 執行期資料(上傳影片、註冊帳號)存放位置;不會被 commit
export const STORAGE = process.env.STORAGE_DIR || fileURLToPath(new URL('../storage', import.meta.url));
