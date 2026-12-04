// Quran data: loading, tajweed parsing, word normalization (same rules as the model's training labels), search.

export const RULES = {
  h: ['Hamzat ul-Wasl', '#8a929b', 'Connecting hamza: pronounced only when you start from this word.'],
  s: ['Silent letter', '#8a929b', 'Written but not pronounced.'],
  l: ['Lam Shamsiyyah', '#8a929b', 'The lam is silent; the next letter is doubled.'],
  n: ['Normal Madd · 2 counts', '#e08a1e', 'Natural prolongation: hold the vowel for 2 counts.'],
  p: ['Permissible Madd · 2/4/6', '#f0a43a', 'Madd ʿArid / Leen at a stop: hold 2, 4 or 6 counts.'],
  m: ['Necessary Madd · 6 counts', '#c0392b', 'Madd Lazim: always hold the vowel for 6 counts.'],
  o: ['Obligatory Madd · 4–5', '#d9541e', 'Madd Muttasil / Munfasil: hold the vowel for 4–5 counts.'],
  q: ['Qalqalah', '#2f7de1', 'Echo/bounce on ق ط ب ج د when it has sukoon.'],
  c: ['Ikhfaʾ Shafawi', '#1aa37a', 'Hide meem sakinah before ب, lightly with ghunnah.'],
  f: ['Ikhfaʾ', '#1aa37a', 'Hide noon sakinah/tanween with ghunnah (2 counts).'],
  w: ['Idghām Shafawi', '#1aa37a', 'Merge meem sakinah into the following meem with ghunnah.'],
  i: ['Iqlāb', '#7b4fd1', 'Turn noon sakinah/tanween into a hidden meem before ب, with ghunnah.'],
  a: ['Idghām with Ghunnah', '#17a2b8', 'Merge noon sakinah/tanween into ي ن م و with ghunnah.'],
  u: ['Idghām without Ghunnah', '#6c8ea0', 'Merge noon sakinah/tanween into ل ر with no ghunnah.'],
  d: ['Idghām Mutajānisayn', '#6c8ea0', 'Two letters of the same articulation point merge.'],
  b: ['Idghām Mutaqāribayn', '#6c8ea0', 'Two nearby letters merge.'],
  g: ['Ghunnah · 2 counts', '#2bb673', 'Nasal sound for 2 counts on noon / meem mushaddad.'],
};

// ---- normalization: identical to the ASR model's labels ----
const FOLD = { 'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ٲ': 'ا', 'ٳ': 'ا', 'ى': 'ي', 'ئ': 'ي', 'ے': 'ي', 'ی': 'ي', 'ؤ': 'و', 'ة': 'ه', 'ک': 'ك' };
const LETTERS = new Set('ءابتثجحخدذرزسشصضطظعغفقكلمنهوي');
const isMark = c => { const o = c.charCodeAt(0); return (o >= 0x064B && o <= 0x065F) || o === 0x0670 || (o >= 0x06D6 && o <= 0x06ED) || o === 0x0640 || o === 0x200F || o === 0x06DE || (o >= 0x0660 && o <= 0x0669); };
export function normWord(w) {
  let out = '';
  for (let c of w) { if (isMark(c)) continue; c = FOLD[c] || c; if (LETTERS.has(c)) out += c; }
  return out;
}
export const skel = w => { const s = w.replace(/[اء]/g, ''); return s || w; };
export function lev(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let p = new Array(n + 1); for (let j = 0; j <= n; j++) p[j] = j;
  for (let i = 1; i <= m; i++) { let prev = p[0]; p[0] = i; for (let j = 1; j <= n; j++) { const t = p[j]; p[j] = Math.min(p[j] + 1, p[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; } }
  return p[n];
}
export function wordCost(h, e) { const a = skel(h), b = skel(e); if (a === b) return 0; return lev(a, b) / Math.max(a.length, b.length); }

// ---- tajweed markup -> words with colored segments ----
function parseAyah(t) {
  const segs = []; const re = /\[([a-z])(?::\d+)?\[([^\]]*)\]/g; let last = 0, m;
  while ((m = re.exec(t))) { if (m.index > last) segs.push([null, t.slice(last, m.index)]); segs.push([m[1], m[2]]); last = re.lastIndex; }
  if (last < t.length) segs.push([null, t.slice(last)]);
  // split into words on spaces, keeping rule classes across the split
  const words = []; let cur = [];
  const flush = () => { if (cur.length) { words.push(cur); cur = []; } };
  for (const [cls, text] of segs) {
    const parts = text.split(' ');
    parts.forEach((p, i) => { if (i > 0) flush(); if (p) cur.push([cls, p]); });
  }
  flush();
  const out = [];
  for (const sg of words) {
    const plain = sg.map(s => s[1]).join(''), n = normWord(plain), prev = out[out.length - 1];
    if (prev && (n === '' || n === 'ا' || n === 'ي')) { // stop marks / split tanween belong to the previous word
      prev.segs.push(...sg); prev.plain += plain; prev.n += n; continue;
    }
    out.push({ segs: sg, plain, n });
  }
  return out;
}

export class Quran {
  async load() {
    const raw = await (await fetch(new URL('../data/quran.json', import.meta.url))).json();
    this.surahs = raw.surahs.map(s => ({
      ...s, ayahs: s.ayahs.map(a => ({ ...a, e: a.e || '', words: parseAyah(a.t) })), // e: translation, only if one was added to the data
    }));
    this.flat = []; // every ayah in order
    this.surahs.forEach(s => s.ayahs.forEach(a => { a.s = s.n; this.flat.push(a); }));
    this.sf = []; { let c = 0; this.surahs.forEach(s => { this.sf[s.n] = c; c += s.ayahs.length; }); }
    // flat word index for search
    this.sw = []; this.swa = [];
    this.flat.forEach((a, ai) => a.words.forEach((w, wi) => { if (w.n) { this.sw.push(skel(w.n)); this.swa.push(ai); } }));
    return this;
  }
  surah(n) { return this.surahs[n - 1]; }
  ayah(s, i) { return this.surahs[s - 1].ayahs[i - 1]; }

  /** Find where a recognized phrase occurs. restrict = [startAyahIdx, endAyahIdx) in this.flat, or null for the whole Quran. */
  locate(hyp, restrict, near) {
    const H = hyp.split(' ').filter(Boolean).map(skel); if (H.length < 3) return null;
    const k = Math.min(6, H.length), q = H.slice(-k);
    let lo = 0, hi = this.sw.length;
    if (restrict) { lo = this.firstWord(restrict[0]); hi = this.firstWord(restrict[1]); }
    let best = null;
    for (let s = lo; s + k <= hi; s++) {
      let hits = 0; for (let j = 0; j < k; j++) if (this.sw[s + j] === q[j]) hits++;
      if (hits < Math.ceil(k * 0.5)) continue;
      let c = 0; for (let j = 0; j < k; j++) c += this.sw[s + j] === q[j] ? 0 : Math.min(1, lev(this.sw[s + j], q[j]) / Math.max(q[j].length, 1));
      c /= k;
      const score = c + (near === undefined ? 0 : Math.min(0.15, Math.abs(s - near) * 0.003)); // equally good matches: the one nearest the reciter wins
      if (!best || score < best.score) best = { cost: c, score, start: s, k };
    }
    if (!best || best.cost > 0.3) return null;
    const endW = best.start + best.k - 1, ai = this.swa[endW], a = this.flat[ai];
    const wordInAyah = endW - this.firstWord(ai);
    return { cost: best.cost, ayah: a, ayahIdx: ai, word: wordInAyah, k: best.k };
  }
  firstWord(ayahIdx) {
    if (!this._fw) { this._fw = new Int32Array(this.flat.length + 1); let c = 0; this.flat.forEach((a, i) => { this._fw[i] = c; c += a.words.filter(w => w.n).length; }); this._fw[this.flat.length] = c; }
    return this._fw[ayahIdx];
  }
  /** Best matching ayahs for a text query (normalized words). */
  search(text, limit = 8) {
    const q = text.split(' ').map(normWord).filter(Boolean).map(skel); if (!q.length) return [];
    const set = new Set(q), res = [];
    this.flat.forEach((a, i) => {
      let hits = 0; const ws = a.words.map(w => skel(w.n));
      for (const w of ws) if (set.has(w)) hits++;
      if (!hits) return;
      let seq = 0; // consecutive-order bonus
      for (let j = 0; j < ws.length; j++) { for (let l = 0; l < q.length; l++) { let r = 0; while (j + r < ws.length && l + r < q.length && ws[j + r] === q[l + r]) r++; if (r > seq) seq = r; } }
      res.push({ ayah: a, score: hits / Math.max(q.length, 1) + seq * 0.5 - ws.length * 0.002 });
    });
    return res.sort((x, y) => y.score - x.score).slice(0, limit);
  }
}

export const wordAudioUrl = (s, a, w) => `https://audio.qurancdn.com/wbw/${String(s).padStart(3, '0')}_${String(a).padStart(3, '0')}_${String(w).padStart(3, '0')}.mp3`;
export const RECITERS = {
  Alafasy_128kbps: 'Mishary Alafasy',
  Abdul_Basit_Murattal_192kbps: 'Abdul Basit (Murattal)',
  Husary_128kbps: 'Mahmoud Al-Husary',
  Minshawy_Murattal_128kbps: 'Al-Minshawi (Murattal)',
  'Abdurrahmaan_As-Sudais_192kbps': 'Abdur-Rahman As-Sudais',
  Maher_AlMuaiqly_128kbps: 'Maher Al-Muaiqly',
  'Saood_ash-Shuraym_128kbps': 'Saud Ash-Shuraim',
  Hudhaify_128kbps: 'Ali Al-Hudhaify',
  Muhammad_Ayyoub_128kbps: 'Muhammad Ayyub',
  Yasser_Ad_Dussary_128kbps: 'Yasser Ad-Dussary',
};
export const ayahAudioUrl = (rec, s, a) => `https://everyayah.com/data/${rec}/${String(s).padStart(3, '0')}${String(a).padStart(3, '0')}.mp3`;
