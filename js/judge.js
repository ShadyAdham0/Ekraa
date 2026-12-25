// The spelling judge. The model writes down every sound it hears (its `phonemes` output, next to the follower's letters);
// here those sounds are compared with the sounds each word of the text should have.
// Pure functions and no page access, so tools/simulate.mjs runs the same code.

const VOWELS = 'َُِ', LONG = { 'َ': 'ا', 'ُ': 'و', 'ِ': 'ي' }, HAMZA = 'ء', V = 43;
/** How much more likely the sounds heard have to be than the sounds of the text (difference of log-probabilities): below CHECK the
 *  word counts as right, from CHECK it is shown as "check this word", from SURE as a mistake. */
export const CHECK = 6, SURE = 7.5;
/** These limits are meant for a voice as clear to the model as a professional reciter's, where the best sound usually leads the second best by CLEAR. In an
 *  ordinary voice the model is less certain of everything, of mistakes too, so there the limits come down in the same measure. */
const CLEAR = 7.2, scale = lead => Math.min(1.1, Math.max(0.5, lead / CLEAR));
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
  /** a pass: T rows starting at session row g; before: rows in front of these that the model still had in mind */
  add(g, T, ph, before = 0) {
    const end = g + T;
    if (end > this.heard.length) { const size = Math.max(end, this.heard.length * 2), lp = new Float32Array(size * V), h = new Float32Array(size); lp.set(this.lp); h.set(this.heard); this.lp = lp; this.heard = h; }
    if (g > this.n) { this.lp.fill(-20, this.n * V, g * V); for (let t = this.n; t < g; t++) this.lp[t * V] = 0; this.holes.push([this.n, g]); } // too slow: a stretch no pass covered
    for (let t = 0; t < T; t++) {
      const old = this.heard[g + t], now = Math.min(1, g > before ? (before + t + 1) / BEFORE : 1) * Math.min(1, (T - t) / AFTER);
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

/** by how much each sound that was heard leads the next best one, where it does most in its first rows */
function leads(q, pos) {
  const C = CHARS.length, F = q.length / C;
  return pos.map((from, i) => {
    let most = 0;
    for (let t = from; t < Math.min(from + 4, pos[i + 1] ?? F); t++) { let a = -99, b = -99; for (let c = 0; c < C; c++) { const x = q[t * C + c]; if (x > a) { b = a; a = x; } else if (x > b) b = x; } most = Math.max(most, a - b); }
    return most;
  });
}
const middle = v => (v.length ? [...v].sort((a, b) => a - b)[v.length >> 1] : CLEAR);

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
const CLOSING = 'صَدَقَلَاهُلعَظِيم';
/** "Allah the Almighty has spoken the truth", said when the recitation is over; nowhere in the text. -> how many of the sounds heard come before it */
function closing(heard) {
  const from = Math.max(0, heard.length - CLOSING.length - 6); let prev = [...CLOSING, ''].map((_, j) => [j, from]); // [how many differ, where it began]
  for (let i = from + 1; i <= heard.length; i++) {
    const cur = [[0, i]];
    for (let j = 1; j <= CLOSING.length; j++) {
      const [d, at] = prev[j - 1], c = d + (heard[i - 1] !== CLOSING[j - 1]), up = prev[j], left = cur[j - 1];
      cur.push(c <= up[0] + 1 && c <= left[0] + 1 ? [c, at] : up[0] < left[0] ? [up[0] + 1, up[1]] : [left[0] + 1, left[1]]);
    }
    prev = cur;
  }
  const [d, at] = prev[CLOSING.length]; return d <= 4 ? at : heard.length;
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
const REPEAT = 1.9, UNSURE = 4, FEW = 5; // what going back to an earlier word costs, in differing sounds; how much more when what follows does not begin like that word
/** All of `heard` against some stretch of `ref`, preferably starting at p0. The reciter may go back to an earlier word (starts: where words begin when
 *  they are said again; ends: where they end). -> ops {p: place in ref, r: sound of the text ('' = extra), h: sound heard ('' = missing), i: its number in heard, v: changes at every going back} */
function align(heard, ref, p0, starts, ends) {
  const n = heard.length, m = ref.length, W = m + 1, K = starts.length;
  const D = new Float32Array((n + 1) * W), B = new Uint8Array((n + 1) * W), J = new Int32Array((n + 1) * K), rows = [0, 1, 2].map(() => new Int32Array(W + 1));
  for (let j = 0; j <= m; j++) D[j] = j >= p0 ? (j - p0) * 0.12 : (p0 - j) * 0.08;
  const same = (i, j, to) => { while (i < to && heard[i] === ref[j]) { i++; j++; } return i >= to; };
  /** do the sounds after the first i go on like the text from j on? The next FEW, or all that are left; or all but one of eight */
  const begins = (i, j) => {
    const few = Math.min(n, i + FEW), to = i + 8; while (i < few && heard[i] === ref[j]) { i++; j++; }
    return i >= few || (to <= n && (same(i + 1, j + 1, to) || same(i + 1, j, to) || same(i, j + 1, to)));
  };
  /** the best place after `to` to go back from, after i sounds; when only a few follow, only from the end of a word: more likely they are a wrong word */
  const from = (i, to, few) => {
    if (!few) return rows[i % 3][Math.min(m, to + 1)];
    let j = to; for (const e of ends) if (e > to && (j === to || D[i * W + e] < D[i * W + j])) j = e; return j;
  };
  for (let i = 1; i <= n; i++) {
    const at = i * W, up = at - W, c0 = heard[i - 1];
    D[at] = D[0] + i; B[at] = 1;
    for (let j = 1; j <= m; j++) {
      const hit = c0 === ref[j - 1]; let c = D[up + j - 1] + (hit ? 0 : 1), b = 0;
      if (D[up + j] + 1 < c + (hit ? 1e-4 : 0)) { c = D[up + j] + 1; b = 1; } // (of two equal sounds the first one counts, the second is the extra one)
      if (D[at + j - 1] + 1 < c + (hit ? 1e-4 : 0)) { c = D[at + j - 1] + 1; b = 2; } // (and of two equal ones in the text the first was said)
      D[at + j] = c; B[at + j] = b;
    }
    const least = rows[i % 3], left = n - i, few = left < FEW;
    least[m] = m; for (let j = m - 1; j >= 0; j--) least[j] = D[at + j] <= D[at + least[j + 1]] ? j : least[j + 1]; // the best place from j on
    for (let k = 0; left && k < K; k++) {
      const to = starts[k], sure = begins(i, to); if (few && !sure) continue;
      const go = (i0, b) => { const j = from(i0, to, few), c = D[i0 * W + j] + REPEAT + (sure ? 0 : UNSURE); if (j > to && c < D[at + to]) { D[at + to] = c; B[at + to] = b; J[i * K + k] = j; } };
      if (left > 1) go(i, 3);
      if (sure && i > 2 && heard[i - 2] === HAMZA && VOWELS.includes(heard[i - 1]) && ref[to] !== HAMZA) go(i - 2, 4); // started with a hamza that is not said when reading on
    }
  }
  let j = 0; for (let k = 1; k <= m; k++) if (D[n * W + k] < D[n * W + j]) j = k;
  const cost = D[n * W + j], ops = []; let i = n, v = 0;
  while (i > 0) {
    const b = B[i * W + j];
    if (b === 0) { i--; j--; ops.push({ p: j, r: ref[j], h: heard[i], i, v }); }
    else if (b === 1) { i--; ops.push({ p: j, r: '', h: heard[i], i, v }); }
    else if (b === 2) { j--; ops.push({ p: j, r: ref[j], h: '', i: i - 1, v }); }
    else { const j0 = J[i * K + starts.indexOf(j)]; if (b === 4) for (const i0 = i - 2; i > i0;) { i--; ops.push({ p: j, r: '', h: heard[i], i, v }); } j = j0; v++; }
  }
  return { ops: ops.reverse(), cost };
}
const GAP = 6; // rows without a sound that may be a stop for breath
/** Lines what was heard up with the text. Where they differ between two words, the reciter may have stopped there (or, where a stop was
 *  assumed, may have read on): whichever fits better counts. gap: rows without a sound after each sound heard, if known. */
function fit(heard, gap, s, a, w) {
  const ayat = REF.surahs[s], ahead = 12 + Math.ceil(heard.length / 3), lastOf = ay => ayat[ay - 1][1].length - 1;
  const run = stops => { const r = reference(s, a, w, stops, ahead); return { ...r, ...align(heard, r.text, r.p0, r.again, [...r.starts.slice(1), r.text.length]), stops }; };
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
/** Another word than the one expected: after the last word that fits come about a word's worth of sounds, most of them different, and then the reciter stops
 *  or goes back. They all count to the word that should have been there. (Fewer: a word broken off.) far: more than one word, so something else altogether,
 *  perhaps another place (after which nobody comes back at once).
 *  m: length of the text -> Map {number of the op: {word, far}} */
function strange(ops, items, owner, m) {
  const out = new Map(), at = p => (p < m ? owner[p] : items.length); // (nothing is expected after the last word)
  for (let to = ops.length, z; to; to = z) { // from one going back to the next
    const fits = {}; z = to; while (z && ops[z - 1].v === ops[to - 1].v) z--;
    for (const { p, r, h } of ops.slice(z, to)) (fits[at(p)] ||= [0, 0])[r === h ? 0 : 1]++;
    const k = Object.keys(fits).map(Number).findLast(k => { const L = items[k]?.[2].length, [good, bad] = fits[k]; return L > 3 ? good >= 0.6 * L && bad <= 0.4 * L : L && good === L && !bad; });
    let b = z; if (k !== undefined) while (b < to && at(ops[b].p) <= k) b++;
    const word = k === undefined ? at(ops[z].p) : k + 1, rest = ops.slice(b, to), said = rest.filter(o => o.h).length, right = rest.filter(o => o.r === o.h).length;
    if (items[word] && said >= 4 && right <= 0.4 * said) for (let q = b; q < to; q++) out.set(q, { word, far: said > (ops[z].v ? 24 : 14) });
  }
  return out;
}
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
 *  expected next in surah s; half: its beginning may already have been heard; voice: the leads of the sounds heard before this stretch.
 *  -> {words: [{a, w, ok, unsure, soft, letters, expected, heard, n, doubt, row}], skipped: [{a, w}], next: {a, w, half}, off: how badly it fits, 0..1,
 *      leads: [[row, lead]] of the sounds of this stretch} */
export function judge(said, s, a, w, { half = false, check = CHECK, sure = SURE, voice = [] } = {}) {
  let q = said.lp && group(said.lp); const none = { words: [], skipped: [], next: null, leads: [] };
  let [heard, pos, gap] = q ? hear(q) : [[...said.text].map(norm1).join('').replace(/(.)\1+/gu, '$1')];
  const left = closing(heard);
  if (left < heard.length) {
    heard = heard.slice(0, left); if (q) { q = q.subarray(0, pos[left] * CHARS.length); pos = pos.slice(0, left); gap = gap.slice(0, left); }
    if (left < 3) return { ...none, next: { a, w, half }, off: 0 }; // nothing else was said
  }
  let by = 1; if (q) { const L = leads(q, pos); by = scale(middle([...voice, ...L])); check *= by; sure *= by; none.leads = L.map((x, i) => [said.first + pos[i], x]); }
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
  const { text, owner, starts, items, ops, cost } = fit(heard, gap, s, a, w), path = ops.filter(o => o.r), runs = ends(ops), odd = strange(ops, items, owner, text.length);
  let c = cost, m = n; for (const z of odd.keys()) { if (ops[z].r !== ops[z].h) c--; if (ops[z].h) m--; } // how well the rest fits, without a word that is another one
  if (!path.length || (cost / n > 0.45 && !(m >= FEW && m < n && c / m < 0.15))) return none; // noise or another place entirely (there 0.5 or more; the right place stays below 0.3): say nothing rather than guess
  const less = q && doubt(q, pos[0], path.map(o => CHARS.indexOf(o.r)));
  const errs = {}, words = {}, covered = {}, most = {}, row = {}, visit = {}, some = {}, tail = {}, cut = new Set(); let x = -1; // cut: words broken off; x: how far on the path
  const at = p => owner[Math.min(p, owner.length - 1)], stop = at(path[path.length - 1].p), beyond = ops.filter(o => o.p >= text.length).length; // stop: where the reciter is at the end; beyond: sounds after the last word of the surah
  /** the word a sound counts to: what joins two words (the n of a tanwin, the long vowel after -hu and -hi) stands at the start of the second in
   *  the text but belongs to the first, and so does its last vowel when it is held too long. Between a word that fits and one that does not, to the latter */
  const of = (p, r, h, v) => {
    const k = at(p), joint = starts[k] + items[k][3], first = k && (p < joint || (!r && p === starts[k] && h === LONG[text[p - 1]])) ? k - 1 : k;
    if (!k || r === h || p > joint || (r && p === joint)) return first;
    const [bad, before] = [k, k - 1].map(k => (some[v * 999 + k]?.[2] || 0) >= Math.max(2, 0.5 * items[k][2].length));
    return bad === before ? first : bad ? k : k - 1;
  };
  for (const { p, r, h, v } of ops) { // the last word before each going back; how many sounds of a word went by each time, how many were heard, how many inside it differ
    const k = tail[v] = at(p), y = some[v * 999 + k] ||= [0, 0, 0], joint = starts[k] + items[k][3]; if (r) y[0]++; if (h) y[1]++; if (r !== h && (p > joint || (r && p === joint))) y[2]++;
  }
  for (const [z, { p, r, h, i, v }] of ops.entries()) {
    const o = odd.get(z), k = o ? o.word : at(p), own = o ? k : of(p, r, h, v); if (r) x++;
    if (o?.far) continue;
    if (visit[k] !== v) { visit[k] = v; delete row[k]; words[k] = ''; cut.delete(k); } // said again
    if (h) { words[own] = (words[own] || '') + h; if (pos) row[k] ??= said.first + pos[i]; }
    if (r && !o) (covered[k] ||= new Set()).add(p);
    if (r === h) continue;
    const [lo, hi] = runs[v];
    if (p >= text.length && beyond > 2) continue; // said after the last word of the surah (ءَامِين)
    if (i >= hi - 1 && (!h || !r || own !== k)) continue; // a sound dropped or added right at the pause, or before going back (nothing has to join the next word there)
    if (runs[v + 1] && i <= lo + 1 && !r) continue; // the same, counted to what came after going back (v counts down to 0, the last time)
    if (!o && k === tail[v]) { // broken off to go back, or at the stop: too little to tell
      const [went, came] = some[v * 999 + k], all = items[k][2].length; if (v ? went < 0.5 * all : came < 3 || (went <= FEW && went < all - 2)) { cut.add(k); continue; }
    }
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
  const other = [...new Set([...odd.values()].map(o => o.word))].filter(k => errs[k]?.length > 1), end = odd.get(ops.length - 1)?.word; // words said as another one; end: the last one before the stop
  const ks = [...Object.keys(covered).map(Number), ...other], first = Math.min(...ks), last = Math.max(...ks);
  let here = items.findIndex(y => y[0] > a || (y[0] === a && y[1] >= w)); if (here < 0) here = 0;
  const out = [], part = k => (covered[k]?.size || 0) < Math.max(1, 0.5 * items[k][2].length); // only a sliver of the word: it belongs to the neighbouring stretch, or the reciter broke off and went back
  for (let k = first; k <= last; k++) {
    if (!other.includes(k) && ((!covered[k] && items[k][2]) || (cut.has(k) && !errs[k]) || (part(k) && (k === stop || k === last || (k === first && k < here))))) continue; // (not covered: the reciter went back to a word before those of this stretch)
    const [ay, wi] = items[k], ph = text.slice(starts[k] + items[k][3], (starts[k + 1] ?? text.length) + Math.max(0, items[k + 1]?.[3] ?? 0)), bad = errs[k] || [], soft = bad.length === 1 && HEAVY_LIGHT.has(bad[0][0] + bad[0][1]);
    out.push({ a: ay, w: wi, ok: !bad.length, unsure: !!bad.length && most[k] < sure, soft, letters: soft ? bad[0] : null, expected: ph, heard: words[k] || '', n: bad.length, diff: bad, doubt: (most[k] || 0) / by, row: row[k] });
  }
  // words before the first one heard were skipped only when what was heard starts cleanly on a later word (its first two both right)
  const skipped = [], wrong = out.findIndex(y => !y.ok), clean = wrong < 0 ? out.length : wrong;
  if (first > here && clean >= 2 && cost / n < 0.25 && first - here <= (clean >= 5 ? 30 : 12)) // further on needs more proof: it may be a jump
    for (let k = here + (half ? 1 : 0); k < first; k++) if (!(s === 1 && items[k][0] === 1)) skipped.push({ a: items[k][0], w: items[k][1] }); // al-Fatiha: its bismillah is optional
  const to = end !== undefined ? end + other.includes(end) : part(stop) || cut.has(stop) ? stop : stop + 1;
  const next = to < items.length ? { a: items[to][0], w: items[to][1], half: end === undefined && to === stop } : { a: items[stop][0], w: items[stop][1] + 1, half: false };
  return { words: out, skipped, next: out.length ? next : null, off: m ? c / m : cost / n, leads: none.leads, by };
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
    this.voice = Array(12).fill(CLEAR); // how clear this voice is: the leads of the last sounds; until some are heard, as a professional's
    this.quiet = this.peak = 0;
  }
  /** the sounds before this row are settled */
  learn(leads, row = Infinity) { for (const [at, x] of leads) if (at < row) this.voice.push(x); this.voice = this.voice.slice(-300); }
  /** the microphone: loudness v of the last dt seconds, n samples so far */
  level(v, dt, n) {
    this.peak = Math.max(this.peak * 0.9997, v);
    if (v > Math.max(0.01, 0.12 * this.peak)) { this.open ||= { from: Math.max(0, Math.floor((n - 4224) / 640)), at: this.cursor, cut: n < 4800 }; this.quiet = 0; } // cut: the reciter was speaking already when the microphone opened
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
      out.words.push(...r.words); if (!r.lost) out.skipped.push(...r.skipped); this.learn(r.leads);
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
      this.learn(r.leads, W[end + 1].row);
      this.open = { from: W[end + 1].row, at: this.cursor }; this.next = { a: W[end + 1].a, w: W[end + 1].w, half: false }; this.missed = null; this.lost = false;
    }
    out.words.push(...now);
    return out;
  }
  /** the stretch against the text, from the word expected next, else from where the follower was, else with the speech before it that did not fit */
  match({ from, to, at, cut }) {
    const snd = this.sounds, start = snd.after(from, to), lost = this.lost || start > from, { a, w, half } = this.next, { voice } = this;
    const said = snd.read(start, to); let r = { ...judge(said, this.s, a, w, { half, voice }), lost, cut };
    if (!r.next || r.off >= 0.25 || r.skipped.length) {
      if (at.a !== a || at.w !== w) { const q = judge(said, this.s, at.a, at.w, { voice }); if (q.next && (!r.next || q.off < r.off - 0.05)) r = { ...q, lost: true, cut }; }
      if (this.missed && (!r.next || r.skipped.length)) { const q = judge(snd.read(this.missed.from, to), this.s, a, w, { half, voice }); if (q.next && (!r.next || q.skipped.length < r.skipped.length)) r = { ...q, lost, cut: this.missed.cut }; }
    }
    if (r.cut) { r.skipped = []; if (r.words[0]?.ok === false) r.words.shift(); } // what was said before the microphone opened was not heard, and perhaps only the end of the first word that was
    return r;
  }
}
