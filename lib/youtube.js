// YouTube 連結處理:解析影片 ID、確認影片可用、取得標題與長度
const OEMBED = process.env.YT_OEMBED || 'https://www.youtube.com/oembed';
const WATCH = process.env.YT_WATCH || 'https://www.youtube.com/watch';

// 支援 watch?v= / youtu.be / shorts / embed / live / m.youtube.com;只取 11 碼影片 ID,去掉播放清單等參數
export function parseYoutubeId(input) {
  let u;
  try { u = new URL(String(input || '').trim()); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.split('/')[1];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else { const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?]+)/); if (m) id = m[1]; }
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

export const watchUrl = (id) => `https://www.youtube.com/watch?v=${id}`;

// 回傳 { title, author };影片私人/已刪除/不可嵌入時丟出 code='UNAVAILABLE';網路問題回傳 null(不阻擋,交給後續流程)
export async function fetchInfo(id) {
  try {
    const res = await fetch(`${OEMBED}?url=${encodeURIComponent(watchUrl(id))}&format=json`, { signal: AbortSignal.timeout(8000) });
    if ([401, 403, 404].includes(res.status)) {
      throw Object.assign(new Error('無法使用這支影片:可能是私人影片、已被刪除,或擁有者關閉了嵌入播放'), { code: 'UNAVAILABLE' });
    }
    if (!res.ok) return null;
    const d = await res.json();
    return { title: String(d.title || '').slice(0, 80), author: String(d.author_name || '').slice(0, 60) };
  } catch (e) {
    if (e.code === 'UNAVAILABLE') throw e;
    return null;
  }
}

// 盡力取得影片長度(秒);失敗回傳 0
export async function fetchDuration(id) {
  try {
    const res = await fetch(`${WATCH}?v=${id}`, { headers: { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'en' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return 0;
    const html = await res.text();
    const m = html.match(/"lengthSeconds":"(\d+)"/);
    return m ? Number(m[1]) : 0;
  } catch { return 0; }
}
