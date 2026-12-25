// The spelling judge. The model writes down every sound it hears (its `phonemes` output, next to the follower's letters);
// here those sounds are compared with the sounds each word of the text should have.
// Pure functions and no page access, so tools/simulate.mjs runs the same code.

const VOWELS = 'َُِ', LONG = { 'َ': 'ا', 'ُ': 'و', 'ِ': 'ي' }, HAMZA = 'ء', V = 43;
/** How much more likely the sounds heard have to be than the sounds of the text (difference of log-probabilities): below CHECK the
 *  word counts as right, from CHECK it is shown as "check this word", from SURE as a mistake. */
export const CHECK = 4, SURE = 5;
const HEAVY_LIGHT = new Set(['طت', 'صس', 'ضد', 'ظذ', 'قك']); // ط→ت ص→س ض→د ظ→ذ ق→ك

/* ---------- reference sounds ---------- */
/** letters and short vowels only: how long a sound is held (madd, ghunnah, doubled letters) is not a spelling mistake, nor is a plain n or
 *  m where the tajweed hides it (ں, ۾) */
const norm1 = c => (c === 'ۥ' ? 'و' : c === 'ۦ' ? 'ي' : c === 'ں' ? 'ن' : c === '۾' ? 'م' : /[ڇۜـ ]/.test(c) ? '' : c);
const plain = t => t.replace(/ں/g, 'ن').replace(/۾/g, 'م');
let REF = null, GROUP = null, CHARS = ['']; // GROUP: the model's 43 symbols -> index in CHARS, the sounds that are told apart (0: silence and marks)
/** models/judge/phonemes.json (the model's symbols) and data/phonemes.json (the sounds of every ayah) */
export function setRef(symbols, ref) {
  REF = ref; CHARS = [''];
  for (const s in ref.surahs) for (const y of ref.surahs[s]) { y[0] = plain(y[0]); if (y[2]) y[2] = y[2].map(x => (typeof x === 'string' ? plain(x) : x)); }
  ref.stops = ref.stops.map(f => [f[0], plain(f[1]), f[2], plain(f[3])]);
  GROUP = Array.from({ length: V }, (_, i) => { const c = i ? norm1(symbols[i]) : ''; if (!CHARS.includes(c)) CHARS.push(c); return CHARS.indexOf(c); });
}
export async function loadRef() {
  if (REF) return;
  const get = p => fetch(new URL(p, import.meta.url)).then(r => { if (!r.ok) throw new Error(p + ' missing'); return r.json(); });
  const [symbols, ref] = await Promise.all([get('../models/judge/phonemes.json'), get('../data/phonemes.json')]);
  setRef(symbols, ref.stops ? ref : await get('../data/phonemes.json?new')); // the one an older version of the app has stored lacks the stops
}

/* ---------- what was heard ---------- */
const BEFORE = 50, AFTER = 38; // rows of 40 ms: with 2 s of sound before it and 1.5 s after it a pass hears a sound best; with less around it its word counts less
/** The sounds of the whole session, one row per 40 ms. Every pass of the model covers the last seconds again: a row is the average
 *  of all the passes that heard it (this marks a fifth to a quarter fewer right words than one pass per row, and finds as many wrong ones). */
export class Sounds {
  constructor() { this.lp = new Float32Array(V * 1500); this.heard = new Float32Array(1500); this.n = 0; this.holes = []; } // heard: how much the passes so far count, for each row
  /** a pass: T rows starting at session row g */
  add(g, T, ph) {
    const end = g + T;
    if (end > this.heard.length) { const size = Math.max(end, this.heard.length * 2), lp = new Float32Array(size * V), h = new Float32Array(size); lp.set(this.lp); h.set(this.heard); this.lp = lp; this.heard = h; }
    if (g > this.n) { this.lp.fill(-20, this.n * V, g * V); for (let t = this.n; t < g; t++) this.lp[t * V] = 0; this.holes.push([this.n, g]); } // too slow: a stretch no pass covered
    for (let t = 0; t < T; t++) {
      const old = this.heard[g + t], now = Math.min(1, g ? (t + 1) / BEFORE : 1) * Math.min(1, (T - t) / AFTER);
      for (let i = (g + t) * V, k = t * V; k < (t + 1) * V; i++, k++) {
        const x = this.lp[i], y = ph[k]; if (!old) this.lp[i] = y;
        else if (x > -16 || y > -16) this.lp[i] = Math.log((old * Math.exp(x) + now * Math.exp(y)) / (old + now));
      }
      this.heard[g + t] = old + now;
    }
    this.n = Math.max(this.n, end);
  }
  /** no pass covered part of rows a..b: first row after the last such stretch, else a */
  after(a, b) { for (const [x, y] of this.holes) if (y > a && x < b) a = y; return a; }
  /** rows a..b, for judge() */
  read(a, b) { a = Math.max(0, a); b = Math.max(a, Math.min(b, this.n)); return { lp: this.lp.subarray(a * V, b * V), first: a }; }
}
/** log-probabilities [rows, 43] -> [rows, sounds that are told apart] */
function group(lp) {
  const F = lp.length / V, C = CHARS.length, q = new Float32Array(F * C);
  for (let t = 0; t < F; t++) {
    for (let v = 0; v < V; v++) { const x = lp[t * V + v]; if (x > -16) q[t * C + GROUP[v]] += Math.exp(x); }
    for (let c = 0; c < C; c++) q[t * C + c] = Math.log(q[t * C + c] + 1e-7);
  }
  return q;
}
/** the best sound of every row -> [text, the rows where each sound begins, the rows without a sound after it]; a sound that goes on
 *  or comes again at once is one sound */
function hear(q) {
  const C = CHARS.length, pos = [], gap = []; let text = '', last = 0, end = 0;
  for (let t = 0; t < q.length / C; t++) {
    let b = 0, bv = -1e9; for (let c = 0; c < C; c++) if (q[t * C + c] > bv) { bv = q[t * C + c]; b = c; }
    if (b && b !== last) { if (last) gap.push(t - end - 1); text += CHARS[b]; pos.push(t); last = b; }
    if (b) end = t;
  }
  if (last) gap.push(q.length / C - end - 1);
  return [text, pos, gap];
}

/* ---------- the comparison ---------- */
/** what may be said before the ayat and is no part of them: seeking refuge, the bismillah (+: this word begins with a hamza when it is started with) */
const OPENINGS = ['ءَعُوذُ بِلَاهِ مِنَ +شَيطَانِ +رَجِيم', 'بِسمِ +لَاهِ +رَحمَانِ +رَحِيم'].map(x => x.split(' '));
/** The front of `heard` taken for an opening. There may be a breath inside it, so what was heard may begin with any of its words (inside: whether it may) and
 *  end anywhere in it. -> the ways that fit: [[how many of the sounds, how many of them differ]] */
function opening(heard, words, inside) {
  const out = [], n = Math.min(heard.length, 45); // (none has more than 27)
  for (let k = 0; k < (inside ? words.length : 1); k++) {
    const ref = (k && words[k][0] === '+' ? 'ءَ' : '') + words.slice(k).join('').replace(/\+/g, '');
    let prev = Array.from({ length: n + 1 }, (_, j) => j), all = n;
    for (let i = 1; i <= ref.length; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur.push(Math.min(prev[j - 1] + (ref[i - 1] !== heard[j - 1]), prev[j] + 1, cur[j - 1] + 1));
      prev = cur; all = Math.min(all, cur[n]);
    }
    let j = 0; for (let q = 1; q <= n; q++) if (prev[q] < prev[j]) j = q;
    if (prev[j] < 0.3 * ref.length) out.push([j, prev[j]]);
    if (n === heard.length && all < 0.3 * n) out.push([n, all]);
  }
  return out;
}
const place = (a, w) => a * 1000 + w;
/** what a stop after word i of an ayah changes: [sounds that go from its end, sounds there instead, sounds that go from the next start, sounds there instead,
 *  sounds that belong there although reading on swallows them (the n of مَن يَقُولُ)] */
function stopForm([full, ends, , forms], i) {
  for (let k = 0; k < forms.length; k += 2) if (forms[k] === i) { const f = REF.stops[forms[k + 1]]; return [...f, 'ن' + f[1].slice(-1)]; }
  return [VOWELS.includes(full[ends[i] - 1]) ? 1 : 0, '', 0, '', '']; // the last vowel goes
}
/** sounds of the next word that data/phonemes.json counts to this one (عَرَبِيًّا وَصَرَّفْنَا, ذُو ٱنتِقَامٍ): they go from its end at a stop (gone), and the next
 *  word begins with them when it is started (first) */
function lent(gone, first) {
  let k = 0; while (k < gone.length && k < first.length && gone.at(-1 - k) === first.at(-1 - k)) k++;
  while (k && VOWELS.includes(gone.at(-k))) k--;
  return gone.slice(gone.length - k);
}
/** the sounds of the words around word w of ayah a. stops: the places (after which words) where the reciter stops; everywhere else, also
 *  from one ayah to the next, a word is read on into the one after it, which changes the end of the one and the start of the other */
function reference(s, a, w, stops, ahead, back = 6) {
  const ayat = REF.surahs[s], items = []; let cut = 0, lead = '', own = 0, may = ''; // what goes from the next word's start, and what comes there instead
  for (let ay = Math.max(1, a - 1); ay <= ayat.length; ay++) {
    const [full, ends, link] = ayat[ay - 1], n = ends.length; let st = 0;
    for (let i = 0; i < n; i++) {
      const stop = stops.has(place(ay, i)), alone = i < n - 1 ? stopForm(ayat[ay - 1], i) : null, x = alone && !stop ? lent(full.slice(Math.max(st, ends[i] - alone[0]), ends[i]), alone[3]) : '';
      const f = stop ? alone : x ? [x.length, '', 0, x] : i === n - 1 && link && [link[0], link[2], link[1], ''];
      let p = lead + full.slice(st + cut, Math.max(st + cut, ends[i] - (f ? f[0] : 0))) + (f ? f[1] : '');
      if (own > 0 && p[0] === p[1]) own--;
      p = p.replace(/(.)\1+/gu, '$1'); // the same sound twice is heard as one
      if (p && items.length && items[items.length - 1][2].endsWith(p[0])) { p = p.slice(1); own = -1; }
      items.push([ay, i, p, own, may]); st = Math.max(st, ends[i]); [cut, lead] = f ? [f[2], f[3]] : [0, ''];
      [own, may] = alone && !stop ? [alone[2], alone[4]] : [0, '']; // own: where the word itself begins, after the sounds that only join it to the one before; may: swallowed sounds, no mistake when said
    }
    if (ay >= a && items.filter(x => x[0] > a || (x[0] === a && x[1] >= w)).length >= ahead) break;
  }
  let here = items.findIndex(x => x[0] > a || (x[0] === a && x[1] >= w)); if (here < 0) here = items.length - 1;
  const it = items.slice(Math.max(0, here - back), here + ahead); here = Math.min(here, back);
  let text = ''; const owner = [], starts = [];
  it.forEach((x, i) => { starts.push(text.length); text += x[2]; for (let k = 0; k < x[2].length; k++) owner.push(i); });
  return { text, owner, starts, again: starts.map((p, i) => Math.max(0, p + Math.min(it[i][3], it[i][2].length))), items: it, p0: starts[here] };
}
const REPEAT = 2; // what going back to an earlier word costs, in differing sounds
/** All of `heard` against some stretch of `ref`, preferably starting at p0. The reciter may go back to an earlier word (starts: where
 *  words begin when they are said again). -> ops {p: place in ref, r: sound of the text ('' = extra), h: sound heard ('' = missing), i: its number in heard, v: changes at every going back} */
function align(heard, ref, p0, starts) {
  const n = heard.length, m = ref.length, W = m + 1, K = starts.length;
  const D = new Float32Array((n + 1) * W), B = new Uint8Array((n + 1) * W), J = new Int32Array((n + 1) * K), least = new Int32Array(W + 1);
  for (let j = 0; j <= m; j++) D[j] = j >= p0 ? (j - p0) * 0.12 : (p0 - j) * 0.08;
  for (let i = 1; i <= n; i++) {
    const at = i * W, up = at - W, c0 = heard[i - 1];
    D[at] = D[0] + i; B[at] = 1;
    for (let j = 1; j <= m; j++) {
      let c = D[up + j - 1] + (c0 === ref[j - 1] ? 0 : 1), b = 0;
      if (D[up + j] + 1 < c) { c = D[up + j] + 1; b = 1; }
      if (D[at + j - 1] + 1 < c) { c = D[at + j - 1] + 1; b = 2; }
      D[at + j] = c; B[at + j] = b;
    }
    least[m] = m; for (let j = m - 1; j >= 0; j--) least[j] = D[at + j] <= D[at + least[j + 1]] ? j : least[j + 1]; // the best place from j on
    for (let k = 0; k < K; k++) {
      const to = starts[k], j = least[Math.min(m, to + 1)], c = D[at + j] + REPEAT;
      if (j > to && c < D[at + to]) { D[at + to] = c; B[at + to] = 3; J[i * K + k] = j; }
    }
  }
  let j = 0; for (let k = 1; k <= m; k++) if (D[n * W + k] < D[n * W + j]) j = k;
  const cost = D[n * W + j], ops = []; let i = n, v = 0;
  while (i > 0) {
    const b = B[i * W + j];
    if (b === 0) { i--; j--; ops.push({ p: j, r: ref[j], h: heard[i], i, v }); }
    else if (b === 1) { i--; ops.push({ p: j, r: '', h: heard[i], i, v }); }
    else if (b === 2) { j--; ops.push({ p: j, r: ref[j], h: '', i: i - 1, v }); }
    else { j = J[i * K + starts.indexOf(j)]; v++; }
  }
  return { ops: ops.reverse(), cost };
}
const GAP = 6; // rows without a sound that may be a stop for breath
/** Lines what was heard up with the text. Where they differ between two words, the reciter may have stopped there (or, where a stop was
 *  assumed, may have read on): whichever fits better counts. gap: rows without a sound after each sound heard, if known. */
function fit(heard, gap, s, a, w) {
  const ayat = REF.surahs[s], ahead = 12 + Math.ceil(heard.length / 3), lastOf = ay => ayat[ay - 1][1].length - 1;
  const run = stops => { const r = reference(s, a, w, stops, ahead); return { ...r, ...align(heard, r.text, r.p0, r.again), stops }; };
  const first = run(new Set(w ? [place(a, w - 1)] : a > 1 ? [place(a - 1, lastOf(a - 1))] : [])), { ops, owner, starts, items, text } = first; // it begins after a pause
  const runs = ends(ops), tried = new Set(); let best = first;
  for (const { p, r, h, i, v } of ops) {
    if (r === h) continue;
    const k = owner[Math.min(p, owner.length - 1)], quiet = i - runs[v][0] <= 2 || runs[v][1] - i <= 2 || (gap && gap.slice(Math.max(0, i - 3), i + 3).some(g => g >= GAP));
    for (const b of [k - 1, k]) { // the place after word b
      const x = items[b], at = starts[b + 1] ?? text.length; if (!x || p < at - 4 || p > at + 3) continue;
      const key = place(x[0], x[1]); if (tried.has(key) || !(quiet || x[1] === lastOf(x[0]))) continue;
      tried.add(key); const t = new Set(best.stops); t.delete(key) || t.add(key);
      const q = run(t); if (q.cost < best.cost) best = q;
    }
  }
  return best;
}
/** the first and the last sound heard before each going back, {v: [first, last]} */
function ends(ops) { const r = {}; for (const o of ops) { const x = r[o.v] ||= [o.i, o.i]; x[0] = Math.max(0, Math.min(x[0], o.i)); x[1] = Math.max(x[1], o.i); } return r; }
/** The sounds of the text (path: their numbers in CHARS, in the order they were said) laid over the rows from `from` on in the best way.
 *  -> for each of them, how much less likely it is than what was heard there. A sound may go on, or be followed by silence. */
function doubt(q, from, path) {
  const C = CHARS.length, F = q.length / C - from, L = path.length, D = new Float32Array(L + 1).fill(-1e9), B = new Uint8Array(F * (L + 1)), top = new Float32Array(F), out = new Float32Array(L);
  D[0] = 0;
  for (let t = 0; t < F; t++) {
    const o = (from + t) * C, quiet = q[o]; let g = quiet; for (let c = 1; c < C; c++) if (q[o + c] > g) g = q[o + c];
    top[t] = g;
    for (let i = L; i > 0; i--) {
      const e = q[o + path[i - 1]], stay = D[i] + (e > quiet ? e : quiet), enter = D[i - 1] + e;
      if (enter > stay) { D[i] = enter; B[t * (L + 1) + i] = 1; } else D[i] = stay;
    }
    D[0] += quiet;
  }
  let i = L;
  for (let t = F - 1; t >= 0 && i > 0; t--) {
    const o = (from + t) * C, e = q[o + path[i - 1]], b = B[t * (L + 1) + i];
    out[i - 1] += top[t] - (b ? e : Math.max(e, q[o])); i -= b;
  }
  return out;
}
/** said: one stretch of speech, rows of log-probabilities {lp, first: number of the first row} (or its sounds as plain {text}); (a, w): the word
 *  expected next in surah s; half: its beginning may already have been heard.
 *  -> {words: [{a, w, ok, unsure, soft, letters, expected, heard, n, doubt, row}], skipped: [{a, w}], next: {a, w, half}, off: how badly it fits, 0..1} */
export function judge(said, s, a, w, { half = false, check = CHECK, sure = SURE } = {}) {
  const q = said.lp && group(said.lp), none = { words: [], skipped: [], next: null };
  let [heard, pos, gap] = q ? hear(q) : [[...said.text].map(norm1).join('').replace(/(.)\1+/gu, '$1')];
  if (w === 0 && heard.length > 2) { // an opening, if that explains what was heard better than the ayah does
    const ways = new Map([[0, 0]]); let cut = 0, least = Infinity;
    for (const words of s === 1 || s === 9 ? OPENINGS.slice(0, 1) : OPENINGS) // (al-Fatiha begins with the bismillah itself, at-Tawbah has none)
      for (const [n, c] of [...ways]) for (const [j, d] of opening(heard.slice(n), words, !n)) if (!(ways.get(n + j) <= c + d)) ways.set(n + j, c + d);
    if (ways.size > 1) for (const [n, c] of ways) {
      const rest = heard.slice(n), x = c + (n ? 0.5 : 0) + (rest.length < 3 ? rest.length : fit(rest, gap?.slice(n), s, a, w).cost);
      if (x < least) { least = x; cut = n; }
    }
    heard = heard.slice(cut); if (q) { pos = pos.slice(cut); gap = gap.slice(cut); }
    if (cut > 7 && heard.length < 3) return { ...none, next: { a, w, half: false }, off: 0 }; // nothing else was said: the ayah is still to come
  }
  const n = heard.length; if (n < 3) return none;
  const { text, owner, starts, items, ops, cost } = fit(heard, gap, s, a, w), path = ops.filter(o => o.r), runs = ends(ops);
  if (!path.length || cost / n > 0.45) return none; // noise or another place entirely (there 0.5 or more; the right place stays below 0.3): say nothing rather than guess
  const less = q && doubt(q, pos[0], path.map(o => CHARS.indexOf(o.r)));
  const errs = {}, words = {}, covered = {}, most = {}, row = {}, visit = {}, said1 = {}, tail = {}; let x = -1; // x: how far on the path
  const at = p => owner[Math.min(p, owner.length - 1)];
  /** the word a sound counts to: what joins two words (the n of a tanwin, the long vowel after -hu and -hi) stands at the start of the second in
   *  the text but belongs to the first, and so does its last vowel when it is held too long */
  const of = (p, r, h) => { const k = at(p); return k && (p < starts[k] + items[k][3] || (!r && p === starts[k] && h === LONG[text[p - 1]])) ? k - 1 : k; };
  for (const { p, r, v } of ops) { const k = at(p); tail[v] = k; if (r) said1[v * 999 + k] = (said1[v * 999 + k] || 0) + 1; } // the last word before each going back, and how much of a word was said each time
  for (const [z, { p, r, h, i, v }] of ops.entries()) {
    const k = at(p), own = of(p, r, h); if (r) x++;
    if (visit[k] !== v) { visit[k] = v; delete row[k]; words[k] = ''; } // said again
    if (h) { words[own] = (words[own] || '') + h; if (pos) row[k] ??= said.first + pos[i]; }
    if (r) (covered[k] ||= new Set()).add(p);
    if (r === h) continue;
    const [lo, hi] = runs[v];
    if (i >= hi - 1 && (!h || !r || own !== k)) continue; // a sound dropped or added right at the pause, or before going back (nothing has to join the next word there)
    if (runs[v + 1] && i <= lo + 1 && !r) continue; // the same, counted to what came after going back (v counts down to 0, the last time)
    if (v && k === tail[v] && (said1[v * 999 + k] || 0) < 0.5 * items[k][2].length) continue; // broken off to go back
    if (i <= lo + 1 && (!r || r === 'ن') && (h === HAMZA || VOWELS.includes(h))) continue; // a hamza or vowel added when starting (or instead of the n that joins the word before)
    if (i <= lo + 2 && !r && ((h === 'و' && heard[i - 1] === 'ُ') || (h === 'ي' && heard[i - 1] === 'ِ'))) continue; // a long one (ٱؤْتُمِنَ, ٱئْتُونِى)
    if (!r && starts.includes(p) && items[at(p)][4].includes(h)) continue; // مَن يَقُولُ said with its n: a matter of tajweed, not of spelling
    if (r === 'م' && h === 'ن' && text[p + 1] === 'ب') continue; // and مِن بَعدِ
    let d = less ? (r ? less[x] : Math.max(less[x] ?? 0, less[x + 1] ?? 0)) : 99;
    const soft = o => o?.r === HAMZA && !o.h; // a hamza that was not heard is never certain: it is softened in quick reading (قَتلَ أَخِيهِ: the two a become one long one), and the model misses it most
    if (less && (soft(ops[z]) || (soft(ops[z - 1]) && (!h || LONG[r] === h)))) d = Math.min(d, sure - 0.01);
    if (d < check) continue; // the sound of the text is about as likely
    (errs[own] ||= []).push([r, h, d]); most[own] = Math.max(most[own] ?? 0, d); // one clear difference is enough
  }
  const ks = Object.keys(covered).map(Number), first = Math.min(...ks), last = Math.max(...ks), stop = owner[path[path.length - 1].p]; // stop: where the reciter is at the end
  let here = items.findIndex(y => y[0] > a || (y[0] === a && y[1] >= w)); if (here < 0) here = 0;
  const out = [], part = k => (covered[k]?.size || 0) < Math.max(1, 0.5 * items[k][2].length); // only a sliver of the word: it belongs to the neighbouring stretch, or the reciter broke off and went back
  for (let k = first; k <= last; k++) {
    if (part(k) && (k === stop || k === last || (k === first && k < here))) continue;
    const [ay, wi] = items[k], ph = text.slice(starts[k] + items[k][3], (starts[k + 1] ?? text.length) + Math.max(0, items[k + 1]?.[3] ?? 0)), bad = errs[k] || [], soft = bad.length === 1 && HEAVY_LIGHT.has(bad[0][0] + bad[0][1]);
    out.push({ a: ay, w: wi, ok: !bad.length, unsure: !!bad.length && most[k] < sure, soft, letters: soft ? bad[0] : null, expected: ph, heard: words[k] || '', n: bad.length, diff: bad, doubt: most[k] || 0, row: row[k] });
  }
  // words before the first one heard were skipped only when what was heard starts cleanly on a later word (its first two both right)
  const skipped = [], wrong = out.findIndex(y => !y.ok), clean = wrong < 0 ? out.length : wrong;
  if (first > here && clean >= 2 && cost / n < 0.25 && first - here <= (clean >= 5 ? 30 : 12)) // further on needs more proof: it may be a jump
    for (let k = here + (half ? 1 : 0); k < first; k++) if (!(s === 1 && items[k][0] === 1)) skipped.push({ a: items[k][0], w: items[k][1] }); // al-Fatiha: its bismillah is optional
  const to = part(stop) ? stop : stop + 1, next = to < items.length ? { a: items[to][0], w: items[to][1], half: to === stop } : { a: items[stop][0], w: items[stop][1] + 1, half: false };
  return { words: out, skipped, next: out.length ? next : null, off: cost / n };
}

/* ---------- a whole session ---------- */
const PAUSE = 0.3; // seconds of quiet that end a stretch of speech
/** Rules on the words while the recitation goes on, one stretch of speech (between two pauses) at a time. A word that was right is
 *  ruled on as soon as the next one is under way, a mistake once enough was said after it to be certain. */
export class Judge {
  constructor(s, a, w) {
    this.s = s; this.sounds = new Sounds(); this.next = { a, w, half: false }; // next: the word expected where the coming stretch starts
    this.cursor = { a, w };  // where the follower is, set by the page
    this.open = null;        // the stretch being said: {from: its first row, at: the follower's word when it began}
    this.ended = [];         // stretches that have ended but that no pass covers yet: {from, at, to}
    this.missed = null;      // speech that did not fit the text: tried again together with the next stretch, or when the reciter turns out to be elsewhere
    this.lost = false;       // something before the next word was not heard: words that seem left out may have been said
    this.quiet = this.peak = 0;
  }
  /** the microphone: loudness v of the last dt seconds, n samples so far */
  level(v, dt, n) {
    this.peak = Math.max(this.peak * 0.9997, v);
    if (v > Math.max(0.01, 0.12 * this.peak)) { this.open ||= { from: Math.max(0, Math.floor((n - 4224) / 640)), at: this.cursor }; this.quiet = 0; }
    else if (this.open && (this.quiet += dt) >= PAUSE) { this.ended.push({ ...this.open, to: Math.ceil(n / 640) }); this.open = null; }
  }
  /** the reciter is somewhere else: went back, or jumped */
  move(a, w) {
    this.next = { a, w, half: false }; this.cursor = { a, w }; this.lost = true;
    if (this.missed) { this.ended.unshift({ ...this.missed, at: this.cursor }); this.missed = null; }
  }
  /** after a pass of the model: rulings [{a, w, ok, unsure, soft, letters, heard, live}] and words left out [{a, w}]. over: nothing more will be said */
  rule(over = false) {
    const out = { words: [], skipped: [] }, snd = this.sounds;
    if (over && this.open) { this.ended.push({ ...this.open, to: snd.n }); this.open = null; }
    while (this.ended.length && (over || snd.n >= this.ended[0].to)) {
      const x = this.ended.shift(), r = this.match(x);
      if (!r.next) { this.missed = this.missed && x.to - this.missed.from < 350 ? { ...this.missed, to: x.to } : x; this.lost = true; continue; }
      out.words.push(...r.words); if (!r.lost) out.skipped.push(...r.skipped);
      this.next = r.next; this.missed = null; this.lost = false;
    }
    if (!this.open || this.ended.length) return out;
    const x = this.open, to = snd.n, r = this.match({ ...x, to }), W = r.words; // still speaking
    if (!r.next || r.off > 0.35) return out;
    const now = []; let end = -1, all = true;
    for (let i = 0; i + 1 < W.length; i++) {
      const nx = W.slice(i + 1).find(q => q.row !== undefined), since = nx ? to - nx.row : 0; // rows of 40 ms since the next word began
      if (W[i].ok ? since < 8 : since < 38 || !W[i + 1].ok || !W[i + 2]?.ok) { all = false; continue; }
      now.push({ ...W[i], live: true, i });
      if (all && W[i].ok && W[i + 1].ok && W[i + 1].row !== undefined && since >= 38) end = i;
    }
    if (to - x.from > 200 && end >= 0) { // a long stretch: let go of the part that is settled
      if (!r.lost) out.skipped.push(...r.skipped);
      for (const q of now) q.live = q.i > end;
      this.open = { from: W[end + 1].row, at: this.cursor }; this.next = { a: W[end + 1].a, w: W[end + 1].w, half: false }; this.missed = null; this.lost = false;
    }
    out.words.push(...now);
    return out;
  }
  /** the stretch against the text, from the word expected next, else from where the follower was, else with the speech before it that did not fit */
  match({ from, to, at }) {
    const snd = this.sounds, start = snd.after(from, to), lost = this.lost || start > from, { a, w, half } = this.next;
    const said = snd.read(start, to); let r = { ...judge(said, this.s, a, w, { half }), lost };
    if (r.next && r.off < 0.25 && !r.skipped.length) return r;
    if (at.a !== a || at.w !== w) { const q = judge(said, this.s, at.a, at.w); if (q.next && (!r.next || q.off < r.off - 0.05)) r = { ...q, lost: true }; }
    if (this.missed && (!r.next || r.skipped.length)) { const q = judge(snd.read(this.missed.from, to), this.s, a, w, { half }); if (q.next && (!r.next || q.skipped.length < r.skipped.length)) r = { ...q, lost }; }
    return r;
  }
}
