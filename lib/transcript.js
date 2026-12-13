// 逐字稿解析與切段
// 支援三種格式:
//  1) YouTube「顯示轉錄稿」直接複製:  "0:05" 換行 "文字"   或   "0:05 文字"
//  2) SRT:  "00:00:01,000 --> 00:00:03,000" 換行 文字
//  3) VTT:  同 SRT,開頭有 WEBVTT

const toSec = (t) => t.split(':').map(Number).reduce((a, v) => a * 60 + v, 0);
const RE_TIME_ONLY = /^(?:\d{1,2}:)?\d{1,2}:\d{2}$/;
const RE_TIME_INLINE = /^((?:\d{1,2}:)?\d{1,2}:\d{2})\s+(.+)$/;
const RE_ARROW = /^((?:\d{1,2}:)?\d{1,2}:\d{2})[.,]\d{1,3}\s*-->/;

export function parseTranscript(raw) {
  const lines = raw.replace(/\r/g, '').split('\n').map((l) => l.trim());
  const entries = [];
  let cur = null;
  const push = () => { if (cur && cur.text.trim()) entries.push({ start: cur.start, text: cur.text.trim() }); cur = null; };

  for (const line of lines) {
    if (!line) { if (cur && cur.fromArrow) push(); continue; }
    if (/^WEBVTT/i.test(line) || /^\d+$/.test(line)) continue; // VTT 標頭、SRT 編號
    let m;
    if ((m = line.match(RE_ARROW))) { push(); cur = { start: toSec(m[1]), text: '', fromArrow: true }; continue; }
    if (RE_TIME_ONLY.test(line)) { push(); cur = { start: toSec(line), text: '' }; continue; }
    if ((m = line.match(RE_TIME_INLINE))) { push(); cur = { start: toSec(m[1]), text: m[2] }; continue; }
    if (cur) cur.text += (cur.text && /[A-Za-z0-9]$/.test(cur.text) && /^[A-Za-z0-9]/.test(line) ? ' ' : '') + line;
  }
  push();
  return entries.sort((a, b) => a.start - b.start);
}

export function chunkEntries(entries, { maxChars = 260, maxSeconds = 60, maxEntries = 8 } = {}) {
  const segs = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    segs.push({ start: buf[0].start, text: buf.map((b) => b.text).join(' ').replace(/\s+/g, ' ').trim() });
    buf = [];
  };
  for (const e of entries) {
    const chars = buf.reduce((n, b) => n + b.text.length, 0);
    if (buf.length && (chars + e.text.length > maxChars || e.start - buf[0].start >= maxSeconds || buf.length >= maxEntries)) flush();
    buf.push(e);
  }
  flush();
  return segs.map((s, i) => ({
    id: i + 1,
    start: s.start,
    end: segs[i + 1] ? segs[i + 1].start : s.start + 10,
    text: s.text,
  }));
}
