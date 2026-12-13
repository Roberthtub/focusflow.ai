// 簡易登入:帳號寫在 data/users.json(僅存密碼雜湊),以 HMAC 簽章的 token 維持登入狀態
import crypto from 'node:crypto';
import fs from 'node:fs';

const SECRET = process.env.SESSION_SECRET || 'focusflow-dev-secret-change-me';
const TTL_MS = 8 * 60 * 60 * 1000;
const users = JSON.parse(fs.readFileSync(new URL('../data/users.json', import.meta.url), 'utf8'));

export const hashPw = (pw) => crypto.createHash('sha256').update('focusflow:' + pw).digest('hex');
const sign = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');

// 登入失敗鎖定:15 分鐘內 5 次失敗 → 鎖 15 分鐘
const fails = new Map();
const WINDOW = 15 * 60 * 1000, MAX_FAILS = 5;

export function login(email, password) {
  const key = String(email || '').toLowerCase().trim();
  const f = fails.get(key);
  if (f && f.lockedUntil > Date.now()) return { error: '登入失敗次數過多,請 15 分鐘後再試', code: 429 };
  const u = users.find((x) => x.email === key);
  if (!u || u.passwordHash !== hashPw(password || '')) {
    const cur = f && f.first + WINDOW > Date.now() ? f : { count: 0, first: Date.now(), lockedUntil: 0 };
    cur.count++;
    if (cur.count >= MAX_FAILS) cur.lockedUntil = Date.now() + WINDOW;
    fails.set(key, cur);
    const left = Math.max(0, MAX_FAILS - cur.count);
    return { error: `帳號或密碼錯誤(還可嘗試 ${left} 次)`, code: 401 };
  }
  fails.delete(key);
  const payload = Buffer.from(JSON.stringify({ email: u.email, name: u.name, role: u.role, exp: Date.now() + TTL_MS })).toString('base64url');
  return { token: `${payload}.${sign(payload)}`, user: { email: u.email, name: u.name, role: u.role } };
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
    const user = verify(h.startsWith('Bearer ') ? h.slice(7) : '');
    if (!user) return res.status(401).json({ error: '請先登入' });
    if (roles && !roles.includes(user.role)) return res.status(403).json({ error: '沒有權限' });
    req.user = user;
    next();
  };
}
