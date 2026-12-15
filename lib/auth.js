// 登入與註冊:示範帳號寫在 data/users.json;自助註冊的帳號存在 storage/users.json(密碼用 scrypt 加鹽雜湊)
// token 以 HMAC 簽章維持登入狀態
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STORAGE } from './paths.js';

const SECRET = process.env.SESSION_SECRET || 'focusflow-dev-secret-change-me';
const TTL_MS = 8 * 60 * 60 * 1000;
const MAX_REGISTERED = Number(process.env.MAX_USERS || 300);
const demoUsers = JSON.parse(fs.readFileSync(new URL('../data/users.json', import.meta.url), 'utf8'));

const USERS_FILE = path.join(STORAGE, 'users.json');
let registered = [];
try { registered = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); } catch { /* 第一次執行 */ }
function persist() {
  fs.mkdirSync(STORAGE, { recursive: true });
  const tmp = USERS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(registered));
  fs.renameSync(tmp, USERS_FILE);
}

export const hashPw = (pw) => crypto.createHash('sha256').update('focusflow:' + pw).digest('hex'); // 示範帳號用
const sign = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const findUser = (email) => demoUsers.find((x) => x.email === email) || registered.find((x) => x.email === email);

function checkPw(u, pw) {
  if (u.salt) {
    const h = crypto.scryptSync(pw, u.salt, 64);
    const b = Buffer.from(u.hash, 'hex');
    return b.length === h.length && crypto.timingSafeEqual(h, b);
  }
  return u.passwordHash === hashPw(pw);
}

function session(u) {
  const payload = Buffer.from(JSON.stringify({ email: u.email, name: u.name, role: u.role, exp: Date.now() + TTL_MS })).toString('base64url');
  return { token: `${payload}.${sign(payload)}`, user: { email: u.email, name: u.name, role: u.role } };
}

// 登入失敗鎖定:15 分鐘內 5 次失敗 → 鎖 15 分鐘
const fails = new Map();
const WINDOW = 15 * 60 * 1000, MAX_FAILS = 5;

export function login(email, password) {
  const key = String(email || '').toLowerCase().trim();
  const f = fails.get(key);
  if (f && f.lockedUntil > Date.now()) return { error: '登入失敗次數過多,請 15 分鐘後再試', code: 429 };
  const u = findUser(key);
  if (!u || !checkPw(u, String(password || ''))) {
    const cur = f && f.first + WINDOW > Date.now() ? f : { count: 0, first: Date.now(), lockedUntil: 0 };
    cur.count++;
    if (cur.count >= MAX_FAILS) cur.lockedUntil = Date.now() + WINDOW;
    fails.set(key, cur);
    return { error: `帳號或密碼錯誤(還可嘗試 ${Math.max(0, MAX_FAILS - cur.count)} 次)`, code: 401 };
  }
  fails.delete(key);
  return session(u);
}

// 自助註冊:一律建立「學生」身分;成功後直接登入
export function register({ email, password, name }) {
  const e = String(email || '').toLowerCase().trim();
  const n = String(name || '').trim();
  const pw = String(password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) || e.length > 100) return { error: 'Email 格式不正確', code: 400 };
  if (!n || n.length > 20) return { error: '請輸入 1 到 20 字的顯示名稱', code: 400 };
  if (pw.length < 8 || pw.length > 64) return { error: '密碼長度需為 8 到 64 個字元', code: 400 };
  if (findUser(e)) return { error: '這個 Email 已經註冊過了,請直接登入', code: 409 };
  if (registered.length >= MAX_REGISTERED) return { error: '註冊人數已達上限', code: 403 };
  const salt = crypto.randomBytes(16).toString('hex');
  const u = { email: e, name: n, role: 'student', salt, hash: crypto.scryptSync(pw, salt, 64).toString('hex'), createdAt: Date.now() };
  registered.push(u);
  persist();
  return session(u);
}

export function verify(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = sign(payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.exp > Date.now() ? data : null;
  } catch { return null; }
}

export function requireAuth(roles) {
  return (req, res, next) => {
    const h = req.headers.authorization || '';
    // <video> 標籤無法帶標頭,GET 請求允許用 ?t= 帶 token
    const tok = h.startsWith('Bearer ') ? h.slice(7) : req.method === 'GET' ? String(req.query.t || '') : '';
    const user = verify(tok);
    if (!user) return res.status(401).json({ error: '請先登入' });
    if (roles && !roles.includes(user.role)) return res.status(403).json({ error: '沒有權限' });
    req.user = user;
    next();
  };
}
