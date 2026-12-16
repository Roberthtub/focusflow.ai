// 逐字稿去標點:把標點符號全部換成空格,並合併連續空格。
// 例外:數字中間的 . , :(3.14、1,000、10:30)與英文單字中間的 ' 、 -(don't、well-known)會保留,避免把內容切壞。
const KEEP_BETWEEN_DIGITS = /(?<=\d)[.,:](?=\d)/g;
const PUNCT = /[，。、！？；：,.!?;:「」『』（）()\[\]【】《》〈〉…—–“”‘’"'‧·~～]/g;

export function stripPunctuation(text) {
  const keep = [];
  let s = String(text)
    // 先把要保留的符號換成占位字元
    .replace(KEEP_BETWEEN_DIGITS, (m) => { keep.push(m); return '\uE000'; })
    .replace(/(?<=[A-Za-z])['’](?=[A-Za-z])/g, () => { keep.push("'"); return '\uE000'; })
    .replace(PUNCT, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let i = 0;
  s = s.replace(/\uE000/g, () => keep[i++]);
  return s;
}

export function stripEntries(entries) {
  return entries
    .map((e) => ({ ...e, text: stripPunctuation(e.text) }))
    .filter((e) => e.text);
}
