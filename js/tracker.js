// Aligns the live recognized words to the expected text: tracks position, flags wrong / skipped / mispronounced words.
// A word is only called a mistake after several independent recognition passes agree (the model sees every word in
// many overlapping windows), and words at the edges of the audio window are never judged.
import { wordCost, skel } from './data.js';

export const ST = { PENDING: 0, OK: 1, LETTER: 2, WRONG: 3, SKIPPED: 4 };
const P = globalThis.__P || {}; // tuning overrides (tests only)
const SKIP = P.SKIP ?? 0.7, INS = P.INS ?? 1.1, SUBBAD = P.SUBBAD ?? 1.0, SUBAHEAD = P.SUBAHEAD ?? 1.5, GOOD = 0.34, BACK = 6, GLUE = P.GLUE ?? 0.1, AGAIN = P.AGAIN ?? 0.6, BACK_COST = P.BACK_COST ?? 0.08, FWD_COST = P.FWD_COST ?? 0.6, FINAL_PEN = 0;
const QUIET_BONUS = P.QB ?? 3, PACE_FACTOR = P.PF ?? 1, PACE_SLACK = P.PS ?? 2, PACE_MAX = P.PM ?? 6; // progress is limited by how long the reciter has actually been speaking
const STUCK = P.STUCK ?? 4, SETTLE = P.SETTLE ?? 999, OKW = P.OKW ?? 4, AC_MIN = P.ACM ?? -3, AC_BAD = P.ACB ?? -1.2, AC_OK = P.ACO ?? -1.5, AC_VOTES = P.ACV ?? 2, CONFIRM = P.CF ?? 2, OK_AFTER = P.OK_AFTER ?? 1, BAD_VOTES = P.BV ?? 3, SKIP_VOTES = 3, MIN_AGE = 5; // a word is only final after ~1 s of passes
const SAME = 3200; // samples: the passes, and the judge, agree this closely on when a word began
const MOVE_MIN = P.MMIN ?? 2.6, MOVE_BY = P.MBY ?? 1.8; // to leave the cursor's place, the last words must fit another one by about three words, and better than here by two

export class Tracker {
  /** words: [{n}] expected normalized word sequence; startIdx: where the reciter begins */
  constructor(words, startIdx = 0) {
    this.E = words; this.N = words.length;
    this.st = new Uint8Array(this.N); this.fin = new Uint8Array(this.N); this.heard = new Array(this.N).fill('');
    this.okSeen = new Uint8Array(this.N); this.okAfter = new Uint8Array(this.N); this.okConf = new Uint8Array(this.N); this.tStart = []; this.tEnd = []; this.acBad = new Uint8Array(this.N); this.acWorst = []; this.fOk = new Uint8Array(this.N); this.fBad = new Uint8Array(this.N); this.acOk = new Uint8Array(this.N); this.bad = new Uint8Array(this.N); this.skipObs = new Uint8Array(this.N);
    this.badKind = new Uint8Array(this.N); this.age = new Uint8Array(this.N); this.bestD = new Float32Array(this.N).fill(9); this.passGood = -1; this.cand = -1; this.stuck = 0; this.stable = 0; this.prevTail = '';
    this.cl = new Int32Array(this.N + 1); for (let i = 0; i < this.N; i++) this.cl[i + 1] = this.cl[i] + words[i].n.length; // cumulative letters
    this.credit = PACE_SLACK * 2; this.voicedTotal = 0; this.said = 0; // said: letters the cursor has passed, repeats included
    this.ptr = startIdx; this.start = startIdx; this.last = startIdx - 1;
    this.end = 0; this.n = 1; // where the last pass ended (samples), and how many fast passes it stood for
    this.sk = words.map(w => skel(w.n)); this.where = new Map(); // the places of every word in the text
    this.sk.forEach((s, i) => { const l = this.where.get(s); if (l) l.push(i); else this.where.set(s, [i]); });
    this.top = this.last; this.was = new Uint8Array(this.N); // the furthest word reached; words read right before the reciter went back
    this.known = this.moveTo = -1; this.redo = []; // known: up to here no pace limit; moveTo: a move one pass has seen; redo: words to repaint
    this.seen = []; // when each word was first seen (samples)
    this.lately = []; this.when = []; // the last words heard, joined over the passes, and when each of them began (samples)
    this.saidAt = []; this.lastAt = undefined; // when each word of the text was said (last), and the one at the cursor
    this.part = new Uint8Array(this.N); // seen cut off by the edge of a window, or ahead of a cursor that waited: said, so never left out
  }

  /** opts: headCut (window starts mid-recitation), tailOpen (speaker is still talking at the window end), at (when each word began, in samples; of the last words of the text) */
  update(text, opts = {}) {
    let H = text.split(' ').filter(Boolean), T = opts.at?.slice(-H.length) || []; const changed = this.redo.splice(0);
    this.rewound = this.leapt = null; this.top = Math.max(this.top, this.last);
    // What is counted per pass below was tuned on a device that manages three or four a second. A slow phone sees each word only two or
    // three times: n is how many of those passes this one stands for, w the weight of what it shows (never enough to decide alone).
    const end = opts.span ? opts.span[0] + opts.span[1] : this.end + 16000 * (opts.voiced ?? 0.3), dt = (end - this.end) / 16000; this.end = end;
    const n = this.n = Math.max(1, Math.min(6, Math.round(Math.min(dt, 2 * (opts.voiced ?? dt) + 0.3) / 0.3))), w = Math.min(2, n);
    const add = (a, e, v = w) => { a[e] = Math.min(250, a[e] + v); };
    if (opts.voiced !== undefined) { // letters the reciter can plausibly have said, at their own pace
      this.voicedTotal += opts.voiced;
      const pace = this.said >= 8 ? Math.min(0.6, Math.max(0.07, this.voicedTotal / this.said)) : 0.18; // seconds per letter
      this.credit = Math.min(PACE_MAX * n, this.credit + opts.voiced / (PACE_FACTOR * pace));
    }
    // the last word is only "still being said" while the transcript keeps changing
    const tail = H.slice(-2).join(' ');
    this.stable = tail === this.prevTail ? this.stable + n : 0; this.prevTail = tail;
    if (this.stable >= 2) opts = { ...opts, tailOpen: false };
    if (!H.length) return changed;
    const at = this.place(H, T, opts, changed); if (at) { H = H.slice(at); T = T.slice(at); } // moved: the words before that belong to the old place
    if (this.ptr >= this.N) return changed;
    const E = this.E, m = H.length, ptr = this.ptr;
    const nxt = Math.max(ptr, this.last + 1); // where the reciter should be now
    const lo = Math.max(this.start, ptr - BACK); let old = lo; // words before `old` were first seen before this window began: here they can only be said again
    if (opts.span) for (let e = this.last; e >= lo; e--) if (this.seen[e] && this.seen[e] < opts.span[0]) { old = e + 1; break; }
    const startMax = Math.min(this.N, nxt + 3), hi = Math.min(this.N, nxt + m * 2 + 8);
    const W = hi - lo; this.passGood = -1; if (W <= 0) return changed;
    const cost = [], bt = [];
    for (let i = 0; i <= m; i++) { cost.push(new Float32Array(W + 1).fill(1e9)); bt.push(new Uint8Array(W + 1)); }
    for (let j = 0; j <= W; j++) {
      const pos = lo + j;
      cost[0][j] = pos > startMax ? cost[0][j - 1] + SKIP : (pos < ptr ? (ptr - pos) * BACK_COST : pos <= nxt ? 0 : (pos - nxt) * FWD_COST) + (pos < old ? AGAIN : 0); // where the text repeats, going on is likelier than saying it again
    }
    const wc = [], S = H.map(skel), sk = this.sk;
    for (let i = 1; i <= m; i++) { const row = new Float32Array(W); for (let j = 0; j < W; j++) row[j] = wordCost(H[i - 1], E[lo + j].n); wc.push(row); }
    for (let i = 1; i <= m; i++) {
      for (let j = 0; j <= W; j++) {
        let best = cost[i - 1][j] + INS, op = 1;
        if (j > 0) {
          const d = wc[i - 1][j - 1], e = lo + j - 1;
          // a mismatching word that exactly equals one of the next expected words means the reciter skipped ahead, not substituted
          const ahead = (j < W && wc[i - 1][j] === 0) || (j + 1 < W && wc[i - 1][j + 1] === 0);
          const c = cost[i - 1][j - 1] + (d <= GOOD ? d * 0.5 : ahead ? SUBAHEAD : SUBBAD);
          if (c < best) { best = c; op = 2; }
          const s = cost[i][j - 1] + SKIP; if (s < best) { best = s; op = 3; }
          // the model wrote two words as one (ان في → انفي), or cut one in two: both were said
          if (j > 1 && cost[i - 1][j - 2] + GLUE < best && S[i - 1] === sk[e - 1] + sk[e]) { best = cost[i - 1][j - 2] + GLUE; op = 4; }
          if (i > 1 && cost[i - 2][j - 1] + GLUE < best && S[i - 2] + S[i - 1] === sk[e]) { best = cost[i - 2][j - 1] + GLUE; op = 5; }
        }
        cost[i][j] = best; bt[i][j] = op;
      }
    }
    let bj = 0, bc = 1e9;
    for (let j = 0; j <= W; j++) if (cost[m][j] <= bc) { bc = cost[m][j]; bj = j; }
    const diag = [], skips = []; let i = m, j = bj;
    while (i > 0) {
      const op = bt[i][j];
      if (op === 2) { diag.push({ e: lo + j - 1, h: i - 1, d: wc[i - 1][j - 1] }); i--; j--; }
      else if (op === 3) { skips.push(lo + j - 1); j--; }
      else if (op === 4) { diag.push({ e: lo + j - 1, h: i - 1, d: 0 }, { e: lo + j - 2, h: i - 1, d: 0 }); i--; j -= 2; }
      else if (op === 5) { diag.push({ e: lo + j - 1, h: i - 1, d: 0 }); i -= 2; j--; }
      else i--;
    }
    // words between the cursor and the first word of this window were left out, but only if the window begins early enough to show them
    if (!opts.span?.[0] || this.tEnd[this.last] > opts.span[0]) for (let e = nxt; e < lo + j; e++) skips.push(e);
    diag.reverse();
    let lastGood = -1;
    // a word still being spoken (last in the transcript) only counts when it is an exact match, never a fragment
    for (const x of diag) if (x.d <= GOOD && !(x.h === m - 1 && opts.tailOpen && x.d > 0)) lastGood = Math.max(lastGood, x.e);
    // leaving out several words takes as many words heard after them (up to three): one word that also fits further on is no leap. Neither are
    // words that also occur behind the cursor (ayat that repeat): the reciter may have gone back to those
    const behind = (e, k) => this.where.get(sk[e]).some(p => { for (let i = 1; i < k; i++) if (sk[p - i] !== sk[e - i]) return false; return p < this.last - 1; });
    for (const g = diag.filter(x => x.d <= GOOD && x.e > this.last && x.e <= lastGood); g.length;) {
      const miss = g.at(-1).e - this.last - g.length; if (miss < 2 || (g.length >= Math.min(3, miss) && !behind(g.at(-1).e, Math.min(3, g.length)))) break;
      this.part[g.pop().e] = 1; lastGood = Math.max(-1, ...diag.filter(x => x.d <= GOOD && x.e <= (g.at(-1)?.e ?? this.last)).map(x => x.e));
    }
    if (lastGood < 0) return changed;
    const rawGood = lastGood; // before the pace limit: words the reciter jumped over are skips even while the cursor is still catching up
    if (opts.voiced !== undefined) { // the model sometimes completes text it has not heard yet: don't run ahead of the speaker
      const E0 = this.E, base = this.cl[Math.max(this.start, this.last + 1)]; let lg = lastGood;
      // once the reciter goes quiet, let the cursor catch up on the last words of an ayah (they are the ones that are still being finished)
      const endOf = e => !opts.tailOpen && (e >= this.N - 1 || (E0[e].ai !== undefined && E0[e].ai !== E0[e + 1].ai));
      while (lg > this.last && lg > this.known && this.cl[lg + 1] - base > this.credit + PACE_SLACK * n + (endOf(lg) ? QUIET_BONUS : 0)) lg--;
      // never freeze: if the limit has blocked all progress for several passes while the transcript keeps matching further on, the reciter is really there
      if (lg <= this.last && rawGood > this.last) { if ((this.stuck += n) >= STUCK) lg = rawGood; } else this.stuck = 0;
      lastGood = Math.max(lg, this.last);
    }
    // a big forward leap in one pass is usually a repeated phrase elsewhere: require two consecutive passes to agree
    if (lastGood - nxt > m + 3) {
      const ok = this.cand >= 0 && lastGood >= this.cand - 1 && lastGood <= this.cand + (n > 1 ? m : 1); // a slow phone finds them some words further on
      this.cand = lastGood; if (!ok) return changed;
    }
    this.cand = -1;
    if (lastGood > this.last) {
      const l = this.cl[lastGood + 1] - this.cl[Math.max(this.start, this.last + 1)];
      this.said += l; this.credit = Math.max(0, (this.stuck >= STUCK ? PACE_SLACK * 2 : this.credit) - l); this.stuck = 0;
    }
    this.passGood = lastGood;

    if (opts.score) this.acoustic(diag, m, rawGood, lastGood, opts, add);
    // The reciter has paused and the transcript stopped changing: that settled transcript is the most reliable look at what was really said,
    // so it decides each word it covers (exactly as spelled), whatever earlier, shakier passes showed.
    if (!opts.tailOpen && this.stable >= SETTLE) for (const x of diag) {
      const e = x.e; if (this.fin[e] || e > lastGood) continue;
      if (x.h === 0 && opts.headCut) continue;
      if (x.d === 0) { this.fOk[e] = 1; this.fBad[e] = 0; continue; }
      const a = E[e].n, b = H[x.h], sa = skel(a), sb = skel(b);
      if (sb.length < 2 || sa.startsWith(sb) && sb.length < sa.length - 1) continue; // a cut-off fragment
      if (x.d > GOOD) continue; // a different word altogether is judged by the vote rules below; this is for spelling differences
      this.fBad[e] = 1; this.fOk[e] = 0;
      if (x.d < this.bestD[e]) { this.bestD[e] = x.d; this.heard[e] = b; }
      this.badKind[e] = (x.d <= GOOD && Math.abs(a.length - b.length) <= 1 && Math.min(a.length, b.length) >= 3) ? ST.LETTER : ST.WRONG;
    }
    for (const x of diag) {
      const e = x.e; if (x.d <= GOOD && e <= lastGood) { this.seen[e] ||= end; if (!(this.saidAt[e] > T[x.h])) this.saidAt[e] = T[x.h]; }
      if (this.fin[e]) continue;
      if (e > lastGood && x.d === 0) continue; // ahead of the speaker
      if (x.d === 0) { // exact match. It only counts as really heard (okConf) when the transcript goes on past it: the model completes text it never heard at its tail
        add(this.okSeen, e);
        if (x.h <= m - 1 - CONFIRM) { add(this.okConf, e); if (this.st[e] >= ST.LETTER) add(this.okAfter, e); }
        continue; }
      const closedTail = x.h === m - 1 && !opts.tailOpen; // the reciter finished this word and went quiet
      const a = E[e].n, b = H[x.h], sa = skel(a), sb = skel(b), prev = e > 0 ? skel(E[e - 1].n) : '';
      if (sb.length > 1 && e <= lastGood + 1 && ((x.h === m - 1 && opts.tailOpen && (x.d <= GOOD || sa.startsWith(sb))) || (x.h === 0 && opts.headCut && sa.endsWith(sb)))) this.part[e] = 1;
      if (e > lastGood && !(closedTail && e === lastGood + 1)) continue;
      // a word at the window edge may be a cut-off fragment of the right word: don't judge those
      if (x.h === 0 && opts.headCut && (sb.length <= 2 || sa.includes(sb) || prev.includes(sb))) continue;
      if (x.h === m - 1 && opts.tailOpen) continue;
      if (e > lastGood && skel(a).startsWith(sb)) continue; // unfinished word
      const letterLike = x.d <= GOOD && Math.abs(a.length - b.length) <= 1 && Math.min(a.length, b.length) >= 3;
      add(this.bad, e);
      if (x.d < this.bestD[e]) { this.bestD[e] = x.d; this.badKind[e] = letterLike ? ST.LETTER : ST.WRONG; this.heard[e] = b; }
    }
    for (const e of skips) if (e >= ptr && e < rawGood && !this.fin[e]) add(this.was[e] && skips.length > 3 ? this.okSeen : this.skipObs, e); // read before going back, and passed over on the way to where they were: not left out
    const cur = diag.findLast(x => x.d <= GOOD && x.e === Math.max(this.last, lastGood)); if (cur || lastGood > this.last) this.lastAt = T[cur?.h];
    this.last = Math.max(this.last, lastGood);

    for (let e = Math.max(this.start, ptr); e <= Math.min(this.N - 1, lastGood); e++) if (!this.fin[e]) add(this.age, e, Math.min(3, n));
    const verdict = e => {
      if ((this.acBad[e] >= AC_VOTES || (this.acBad[e] >= 1 && this.acWorst[e] < -5)) && this.acBad[e] > this.acOk[e]) { this.badKind[e] = ST.LETTER; return ST.LETTER; } // one very clear observation is enough (clean recitations never score below about -1)
      if (this.acOk[e] >= AC_VOTES && this.acOk[e] >= this.acBad[e]) return ST.OK; // the sound confirms it, whatever the transcript guessed // said, but not as written (heard by the sound, not the transcript)
      if (this.fBad[e] && !(this.acOk[e] >= AC_VOTES)) return this.badKind[e] || ST.LETTER; // settled transcript shows a different spelling
      if (this.fOk[e]) return ST.OK;
      // a word only counts as heard when the transcript goes on past it. An exact match at the very end of the transcript is often just the
      // model predicting the expected word before the reciter says it (or instead of what they said), so it must not wash out a real mistake.
      if (this.bad[e] >= BAD_VOTES && this.bad[e] > OKW * this.okSeen[e]) return this.badKind[e]; // clearly misheard far more often than heard right: the occasional exact pass is the model guessing, not you
      const left = this.skipObs[e] >= SKIP_VOTES && !this.bad[e] && !this.part[e];
      if (left && this.okSeen[e] && !this.okConf[e]) return ST.SKIPPED; // only ever 'heard' as the model's guess at the end of the transcript
      // a mistake already shown is only withdrawn by an exact match the transcript goes on past (not the model predicting the word at its tail)
      if (this.okSeen[e] && !(this.st[e] >= ST.LETTER && this.okAfter[e] < OK_AFTER)) return ST.OK;
      if (this.bad[e] >= BAD_VOTES) return this.badKind[e];
      return left ? ST.SKIPPED : ST.PENDING;
    };
    for (let e = Math.max(this.start, ptr); e <= Math.min(this.N - 1, lastGood); e++) {
      if (this.fin[e]) continue;
      const v = verdict(e);
      if (v !== this.st[e]) { this.st[e] = v; changed.push(e); }
    }
    // finalize words that are at least 3 words behind the last good word
    const upto = lastGood >= this.N - 1 ? this.N : lastGood - 2; // keep 3 words open so every word gets several independent passes
    for (let e = ptr; e < upto; e++) {
      if (this.fin[e]) continue;
      if (!this.okSeen[e] && this.age[e] < MIN_AGE) continue; // not enough evidence yet
      let v = verdict(e);
      if (v === ST.PENDING) v = (this.skipObs[e] >= 1 && !this.bad[e] && !this.part[e]) ? ST.SKIPPED : ST.OK;
      if (v !== this.st[e]) { this.st[e] = v; changed.push(e); }
      this.fin[e] = 1;
    }
    while (this.ptr < this.N && this.fin[this.ptr]) this.ptr++;
    return changed;
  }

  /** Acoustic check: the transcript can look right while the sound is not (the model leans on what it knows of the Quran).
   *  Forced-align the EXPECTED words with the audio and see how well each expected letter was really said. */
  acoustic(diag, m, rawGood, lastGood, opts, add) {
    const E = this.E, byE = new Map(); for (const x of diag) byE.set(x.e, x);
    let eA = Infinity; for (const x of diag) { if (x.h === 0 && opts.headCut) continue; eA = Math.min(eA, x.e); }
    if (opts.tailOpen) { let top = -1; for (const x of diag) if (x.h < m - 1) top = Math.max(top, x.e); rawGood = Math.min(rawGood, top); } // the word still being said is cut off: leave it out of the alignment
    if (!isFinite(eA) || rawGood < eA || rawGood - eA > 45) return;
    for (let e = eA; e <= rawGood; e++) { const x = byE.get(e); if (!x) return; } // a skipped word in between would throw the alignment off (garbled words were said, so they stay)
    const sc = opts.score(E.slice(eA, rawGood + 1).map(w => skel(w.n)));
    for (let e = eA; e <= Math.min(rawGood, lastGood); e++) {
      const x = byE.get(e), r = sc[e - eA]; if (!r) continue;
      if (x.h === m - 1 && opts.tailOpen) continue; // still being said
      if (x.h === 0 && opts.headCut) continue; // cut by the window start
      if (opts.span && r.mean > -4 && r.f0 !== undefined && x.d <= GOOD && (x.h < m - 1 || !opts.tailOpen)) { this.tStart[e] = opts.span[0] + r.f0 * opts.span[1]; this.tEnd[e] = opts.span[0] + r.f1 * opts.span[1]; } // when it was said (samples)
      if (this.fin[e]) continue;
      // one letter clearly not said is enough: clean recitations never go below about -1 on any letter, a wrong letter is usually around -10
      if (r.min < AC_MIN || r.mean < AC_BAD) { if (!this.acBad[e] || r.mean < (this.acWorst[e] ?? 0)) this.acWorst[e] = r.mean; add(this.acBad, e); }
      else if (r.min >= AC_OK) add(this.acOk, e);
    }
  }

  /** Where in the text are the last words said? Usually at the cursor. When another place fits them clearly better, the reciter went back,
   *  or left out a passage. Of equally good places the nearest wins; while one behind and one ahead fit alike (ayat that repeat), the
   *  cursor waits for the words that tell them apart. Returns how many words of this window were said before a move. */
  place(now, times, opts, changed) {
    const H = this.lately = this.join(now, times, opts.headCut), when = this.when, gone = H.length - now.length; // the first `gone` words of H are not in this window any more
    const open = opts.tailOpen ? 1 : 0, L = this.last, sk = this.sk, S = H.map(skel), n = this.n, prev = this.moveTo, all = Math.log(this.N + 1);
    this.moveTo = -1;
    const head = e => { while (e > 0 && this.E[e - 1].ai === this.E[e].ai) e--; return e; }; // the first word of the ayah
    const val = s => Math.max(0.2, 1 - Math.log(this.where.get(s)?.length ?? 1) / all); // a word that occurs once tells the place, one that occurs everywhere does not
    // how well H[h0..h] fits the text up to word e: about 1 per word, less when misheard; it stops where the text clearly differs
    const fit = (h, e, h0 = 0) => {
      let s = 0, old = 0; const r = { s: 0, e, from: e + 1, h: h + 1, old }; // from, h: where the fitting words begin, in the text and in H; old > 0: most of them were already taken for these words of the text when they were said
      while (h >= h0 && e >= 0 && s > r.s - 2) {
        const d = S[h] === sk[e] ? 0 : wordCost(H[h], this.E[e].n), off = d > GOOD; if (!off) old += when[h] < this.saidAt[e] + SAME ? 1 : -1;
        if (off && e > 0 && wordCost(S[h], sk[e - 1] + sk[e]) <= 0.2) { s += val(S[h]); e--; } // two words written as one
        else if (off && e > 0 && wordCost(H[h], this.E[e - 1].n) <= GOOD) { s -= 0.7; e--; continue; } // a word of the text is missing
        else if (off && h > h0 && wordCost(H[h - 1], this.E[e].n) <= GOOD) { s -= 0.7; h--; continue; } // a word too many was heard
        else s += val(sk[e]) * (1 - 2.2 * d);
        if (s > r.s) { r.s = s; r.from = e; r.h = h; r.old = old; }
        e--; h--;
      }
      return r;
    };
    // the word at the cursor: only what was said after it can tell of a move
    let c = H.length - 1, back = null, on = null; const behind = [];
    while (c >= 0 && ![0, 1, 2, 3].some(d => L >= d && wordCost(H[c], this.E[L - d].n) <= GOOD && fit(c, L - d).s > 1)) c--;
    for (let k = 0; k < 3 + open && H.length - 1 - k > c; k++) for (const e of this.where.get(S[H.length - 1 - k]) || []) { // the newest words may be misheard, or not finished yet
      if (e > L - 2 && e < L + 5) continue;
      const h = H.length - 1 - k, f = fit(h, e, c + 1); if (e > L && (f.from < L + 5 || h - f.h < 2)) continue; // simply going on from the cursor; or fewer than three words, too few for a leap
      if (e < L && f.old > 0 && when[h] < this.lastAt + SAME) continue; // the first reading of these words, before the one at the cursor
      const left = c >= 0 && f.h - c < 3; // they were at the cursor, then went on there
      if (e === L - 2 && !left) continue; // only the last few words again
      f.k = h; f.s += (left ? 0.8 : 0) + (head(f.from) === f.from ? 0.3 : 0) - 0.4 * Math.max(0, k - open) - 0.15 * Math.log2(1 + Math.abs(L - e) / 10);
      if (e < L) { behind.push(f); if (!back || f.s >= back.s) back = f; } else if (!on || f.s > on.s) on = f;
    }
    const here = X => { // the same words, read as going on from the cursor
      let s = 0; for (let k = 0; k < 3 && X.k - k >= X.h; k++) for (let e = Math.max(0, L - 1); e <= Math.min(this.N - 1, L + 4 + H.length); e++) { const f = fit(X.k - k, e, X.h); if (f.from < L + 5 && f.from > L - 2) s = Math.max(s, f.s - 0.4 * k); }
      return s;
    };
    if (on && on.s > 1.2 && on.s - here(on) > 1) for (let e = on.from; e <= on.e; e++) this.part[e] = 1; // heard there, whatever comes of it
    const X = !on || (back && back.s >= on.s) ? back : on, Y = X === back ? on : back, by = X ? X.s - here(X) : 0;
    if (!X || X.s < MOVE_MIN - (n > 2 ? 0.4 : 0) || by < MOVE_BY || (Y && X.s - Y.s < 1)) return 0; // (a slow phone has to decide on less)
    if (X.k - X.h < 2 && behind.some(f => f.s > X.s - 0.5 && Math.abs(f.from - X.from) > 2)) return 0; // only two words, and another place has them too: wait for the third
    for (let e = L + 1; X.h < X.k && S[X.h] === sk[e]; e++) { X.h++; X.from++; } // what stands before both places (a refrain) was said at the cursor
    if (X.from < X.e && sk[X.from] === sk[L] && head(X.from + 1) > X.from) X.from++; // so was its last word, written as one with the first word of the next ayah
    this.moveTo = X.from;
    if (!(n >= 3 && by >= 2.5) && !(prev >= 0 && Math.abs(X.from - prev) <= (n > 1 ? 6 : 1))) return 0; // two passes have to agree
    const a = head(X.from), rs = X.from - a < 4 && (X === back || a > L) ? a : X.from; // one begins at the beginning of an ayah: if its first words did not fit, they were misheard
    if (X === back) this.goBack(rs, H, X.h, changed);
    else if (rs - L > 40 || L < this.start) { this.jump(rs); this.leapt = { from: L + 1, to: rs }; } // somewhere else altogether, or they never began at the chosen ayah
    else { // left out what lies between, unless it was read before
      for (let e = L + 1; e < rs; e++) if (!this.fin[e] && !this.bad[e] && !this.okSeen[e] && !this.part[e]) this[this.was[e] ? 'okSeen' : 'skipObs'][e] = SKIP_VOTES;
      this.last = rs - 1; this.lastAt = undefined; this.leapt = { from: L + 1, to: rs };
    }
    for (let e = rs; e < X.from; e++) this.part[e] = 1;
    if (X.h < gone) { // some of these words have left the window meanwhile: they were read, the window goes on after them
      const to = Math.max(X.from, Math.min(X.e, X.e - X.k + gone - 1) + 1); this.said += this.cl[to] - this.cl[rs]; this.last = to - 1;
      for (let e = X.from; e < to; e++) { this.okSeen[e] ||= 1; this.seen[e] = 1; }
    }
    this.moveTo = -1; this.known = X.e; this.lately = H.slice(X.h); this.when = when.slice(X.h);
    return Math.max(0, X.h - gone);
  }
  /** The words of this window added to those heard before it: on a slow phone one window shows only two or three whole words. */
  join(H, T, cut) {
    const P = this.lately, W = this.when, m = H.length, known = w => this.where.has(skel(w)); let d = P.length, best = 0; // H[k] is P[d + k]
    if (T.length && P.length) { // by the moment each word began
      const old = T.findIndex(t => t >= W[0] - SAME), i = W.findIndex(t => t >= T[0] - SAME);
      d = old > 0 ? -old : i < 0 ? P.length : i; // (words before the first one kept were said before a move)
      if (d > 0 && cut && !(W[d] < T[0] + SAME)) { this.when = [...W.slice(0, d), ...T.slice(1)].slice(-12); return [...P.slice(0, d), ...H.slice(1)].slice(-12); } // no word began there: the rest of the one before it
    } else for (let o = P.length - m - 1; o < P.length; o++) { // this window ends after the last one, so it covers the end of P
      let c = 0, k = Math.max(0, -o); const a = k;
      for (; k < m && o + k < P.length; k++) { // the same word, or one that was unfinished then, or is cut off now; a word much like it counts a little less
        const p = P[o + k], h = H[k], x = wordCost(p, h);
        if (!x || (o + k === P.length - 1 && p.length > 1 && h.startsWith(p)) || (!k && cut && h.length > 1 && p.endsWith(h))) c++; else if (x <= GOOD) c += 0.8;
      }
      if (c >= best && c && 2 * c >= k - a) { best = c; d = o; }
    }
    const k = d < 0 ? -d : cut && P[d] && (known(P[d]) || (!known(H[0]) && P[d].length >= H[0].length)) ? 1 : 0; // of a word seen twice keep the whole one
    const a = Math.max(0, d + k); this.when = [...this.when.slice(0, a), ...H.slice(k).map((_, i) => T[k + i])].slice(-12);
    return [...P.slice(0, a), ...H.slice(k)].slice(-12);
  }

  /** The reciter reads again from word rs; H[h0..] are the words said there. The stretch up to the cursor is followed anew. */
  goBack(rs, H, h0, changed) {
    const again = new Set(H.slice(h0)), old = this.last; let L = old, r = rs, z = -1;
    // Ayat that repeat: the cursor may have taken the repeated words for the next ayah like them, and nothing was said there.
    while (r > 0 && L > rs && this.sk[r - 1] === this.sk[L]) { r--; L--; }
    if (old - L > 2) {
      while (L > rs && this.skipObs[L] && !this.okSeen[L] && !this.bad[L]) L--; // nor were the words before it left out
      for (let e = L + 1; e <= old; e++) { const w = this.was[e]; this.clear(e, changed); this.was[e] = w; }
      if (this.top === old) this.top = L; this.last = L;
    } else L = old;
    // z: the last word said before going back. Marks up to there are real, later ones came from the repeated words
    for (let h = h0 - 1; h >= Math.max(0, h0 - 3) && z < 0; h--) for (let e = Math.min(this.N - 1, L + 2); e >= Math.max(rs, L - 8); e--) if (wordCost(H[h], this.E[e].n) <= GOOD) { z = e + h0 - 1 - h; break; }
    for (let e = rs; e <= Math.min(this.N - 1, Math.max(L, z)); e++) {
      const real = z >= 0 ? e <= z : this.fin[e] || (this.st[e] !== ST.SKIPPED && !again.has(this.heard[e]));
      if (real && this.st[e] < ST.LETTER && !this.okSeen[e] && this.bad[e] >= BAD_VOTES) { this.st[e] = this.badKind[e]; changed.push(e); } // the wrong word that made them go back
      if (real && this.st[e] >= ST.LETTER) this.fin[e] = 1; else this.clear(e, changed); // a mistake already made stays counted
    }
    this.goTo(rs); this.rewound = { from: rs, to: old };
  }
  /** follow this word anew, but remember that it was read right */
  clear(e, changed) {
    if (this.st[e] === ST.OK) this.was[e] = 1;
    if (this.st[e] !== ST.PENDING) changed.push(e);
    this.st[e] = ST.PENDING; this.heard[e] = ''; this.bestD[e] = 9;
    for (const a of [this.fin, this.okSeen, this.okConf, this.okAfter, this.acBad, this.acOk, this.fOk, this.fBad, this.bad, this.skipObs, this.age, this.badKind, this.part]) a[e] = 0;
  }
  goTo(idx) { this.top = Math.max(this.top, this.last); this.seen.length = Math.min(this.seen.length, idx); this.ptr = idx; this.start = Math.min(this.start, idx); this.last = idx - 1; this.lastAt = undefined; this.cand = this.moveTo = -1; this.stuck = 0; this.credit = PACE_SLACK * 2; }

  /** The judge has heard word k (at: when, in samples): the cursor follows it over at most two words that were not heard. A bigger step is left to place(), which
   *  finds out whether something was left out. */
  reach(k, at) {
    if (k <= this.last || k > this.last + 3 || k >= this.N) return false;
    const l = this.cl[k + 1] - this.cl[Math.max(this.start, this.last + 1)]; this.said += l; this.credit = Math.max(0, this.credit - l);
    this.last = k; this.lastAt = this.saidAt[k] = at; return true;
  }

  /** The reciter is somewhere else in the text, and just said the words from idx on. What was marked so far stays. */
  jump(idx) {
    const L = this.last;
    if (idx <= L) { for (let e = idx; e <= L; e++) if (this.st[e] < ST.LETTER) this.clear(e, this.redo); }
    else { this.settle(L); for (let e = L + 1; e < idx; e++) if (this.was[e] && !this.fin[e]) { this.st[e] = ST.OK; this.fin[e] = 1; this.redo.push(e); } }
    this.goTo(idx); this.known = idx + 5; this.lately = []; this.when = [];
  }
  /** decide the words up to `to` with what is known */
  settle(to) {
    const two = 2 * Math.min(2, this.n); // the votes of two passes
    for (let e = this.ptr; e <= to && e < this.N; e++) if (!this.fin[e]) {
      let v = (this.acBad[e] >= 1 && this.acWorst[e] < -5 && this.acBad[e] > this.acOk[e]) ? ST.LETTER : (this.bad[e] >= BAD_VOTES && this.bad[e] > OKW * this.okSeen[e]) ? this.badKind[e] : this.okSeen[e] ? ST.OK : this.bad[e] >= two ? this.badKind[e] : this.skipObs[e] >= two && !this.part[e] ? ST.SKIPPED : this.st[e] === ST.PENDING ? ST.OK : this.st[e];
      if (v !== this.st[e]) this.redo.push(e);
      this.st[e] = v; this.fin[e] = 1;
    }
  }
  /** The end of the session. Everything recited counts, also what lies after the place where they stopped (they had gone back). */
  closeOut() {
    if (this.bad[this.last + 1] >= BAD_VOTES && !this.okSeen[this.last + 1]) this.last++; // the last word said was a wrong one
    this.settle(this.last); this.top = Math.max(this.top, this.last);
    for (let e = this.last + 1; e <= this.top; e++) if (this.was[e] && !this.fin[e]) { this.st[e] = ST.OK; this.fin[e] = 1; }
    this.last = this.top;
  }
  stats() {
    let ok = 0, letter = 0, wrong = 0, skipped = 0;
    for (let e = this.start; e < this.N; e++) { if (!this.fin[e]) continue; const s = this.st[e]; if (s === ST.OK) ok++; else if (s === ST.LETTER) letter++; else if (s === ST.WRONG) wrong++; else if (s === ST.SKIPPED) skipped++; }
    return { ok, letter, wrong, skipped, total: ok + letter + wrong + skipped };
  }
}
