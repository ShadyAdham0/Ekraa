// Aligns the live recognized words to the expected text: tracks position, flags wrong / skipped / mispronounced words.
// A word is only called a mistake after several independent recognition passes agree (the model sees every word in
// many overlapping windows), and words at the edges of the audio window are never judged.
import { wordCost, skel } from './data.js';

export const ST = { PENDING: 0, OK: 1, LETTER: 2, WRONG: 3, SKIPPED: 4 };
const P = globalThis.__P || {}; // tuning overrides (tests only)
const SKIP = P.SKIP ?? 0.7, INS = P.INS ?? 1.1, SUBBAD = P.SUBBAD ?? 1.0, SUBAHEAD = P.SUBAHEAD ?? 1.5, GOOD = 0.34, BACK = 6, BACK_COST = P.BACK_COST ?? 0.08, FWD_COST = P.FWD_COST ?? 0.6, FINAL_PEN = 0;
const QUIET_BONUS = P.QB ?? 3, PACE_FACTOR = P.PF ?? 1, PACE_SLACK = P.PS ?? 2, PACE_MAX = P.PM ?? 6; // progress is limited by how long the reciter has actually been speaking
const STUCK = P.STUCK ?? 4, SETTLE = P.SETTLE ?? 999, OKW = P.OKW ?? 4, AC_MIN = P.ACM ?? -3, AC_BAD = P.ACB ?? -1.2, AC_OK = P.ACO ?? -1.5, AC_VOTES = P.ACV ?? 2, CONFIRM = P.CF ?? 2, OK_AFTER = P.OK_AFTER ?? 1, BAD_VOTES = P.BV ?? 3, SKIP_VOTES = 3, MIN_AGE = 5; // a word is only final after ~1 s of passes

export class Tracker {
  /** words: [{n}] expected normalized word sequence; startIdx: where the reciter begins */
  constructor(words, startIdx = 0) {
    this.E = words; this.N = words.length;
    this.st = new Uint8Array(this.N); this.fin = new Uint8Array(this.N); this.heard = new Array(this.N).fill('');
    this.okSeen = new Uint8Array(this.N); this.okAfter = new Uint8Array(this.N); this.okConf = new Uint8Array(this.N); this.tStart = []; this.tEnd = []; this.acBad = new Uint8Array(this.N); this.acWorst = []; this.fOk = new Uint8Array(this.N); this.fBad = new Uint8Array(this.N); this.acOk = new Uint8Array(this.N); this.bad = new Uint8Array(this.N); this.skipObs = new Uint8Array(this.N);
    this.badKind = new Uint8Array(this.N); this.age = new Uint8Array(this.N); this.bestD = new Float32Array(this.N).fill(9); this.passGood = -1; this.cand = -1; this.stuck = 0; this.stable = 0; this.prevTail = '';
    this.cl = new Int32Array(this.N + 1); for (let i = 0; i < this.N; i++) this.cl[i + 1] = this.cl[i] + words[i].n.length; // cumulative letters
    this.credit = PACE_SLACK * 2; this.voicedTotal = 0;
    this.ptr = startIdx; this.start = startIdx; this.last = startIdx - 1;
  }

  /** opts: headCut (window starts mid-recitation), tailOpen (speaker is still talking at the window end) */
  update(text, opts = {}) {
    const H = text.split(' ').filter(Boolean); const changed = [];
    if (opts.voiced !== undefined) { // letters the reciter can plausibly have said, at their own pace
      this.voicedTotal += opts.voiced;
      const done = this.cl[Math.max(this.start, this.last + 1)] - this.cl[this.start];
      const pace = done >= 8 ? Math.min(0.6, Math.max(0.07, this.voicedTotal / done)) : 0.18; // seconds per letter
      this.credit = Math.min(PACE_MAX, this.credit + opts.voiced / (PACE_FACTOR * pace));
    }
    // the last word is only "still being said" while the transcript keeps changing
    const tail = H.slice(-2).join(' ');
    this.stable = tail === this.prevTail ? this.stable + 1 : 0; this.prevTail = tail;
    if (this.stable >= 2) opts = { ...opts, tailOpen: false };
    if (!H.length) return changed;
    { const rw = this.checkRewind(H, opts); if (rw) return rw; }
    if (this.ptr >= this.N) return changed;
    const E = this.E, m = H.length, ptr = this.ptr;
    const nxt = Math.max(ptr, this.last + 1); // where the reciter should be now
    const lo = Math.max(this.start, ptr - BACK), startMax = Math.min(this.N, nxt + 3), hi = Math.min(this.N, nxt + m * 2 + 8);
    const W = hi - lo; this.passGood = -1; if (W <= 0) return changed;
    const cost = [], bt = [];
    for (let i = 0; i <= m; i++) { cost.push(new Float32Array(W + 1).fill(1e9)); bt.push(new Uint8Array(W + 1)); }
    for (let j = 0; j <= W; j++) {
      const pos = lo + j;
      cost[0][j] = pos <= startMax ? (pos < ptr ? (ptr - pos) * BACK_COST : pos <= nxt ? 0 : (pos - nxt) * FWD_COST) : cost[0][j - 1] + SKIP;
    }
    const wc = [];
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
        }
        cost[i][j] = best; bt[i][j] = op;
      }
    }
    let bj = 0, bc = 1e9;
    for (let j = 0; j <= W; j++) if (cost[m][j] <= bc) { bc = cost[m][j]; bj = j; }
    const diag = [], skips = []; let i = m, j = bj;
    while (i > 0 || (j > 0 && lo + j > startMax)) {
      if (i === 0) { skips.push(lo + j - 1); j--; continue; }
      const op = bt[i][j];
      if (op === 2) { diag.push({ e: lo + j - 1, h: i - 1, d: wc[i - 1][j - 1] }); i--; j--; }
      else if (op === 3) { skips.push(lo + j - 1); j--; }
      else i--;
    }
    for (let e = nxt; e < lo + j; e++) skips.push(e); // words before where this window starts were not recited
    diag.reverse();
    let lastGood = -1;
    // a word still being spoken (last in the transcript) only counts when it is an exact match, never a fragment
    for (const x of diag) if (x.d <= GOOD && !(x.h === m - 1 && opts.tailOpen && x.d > 0)) lastGood = Math.max(lastGood, x.e);
    if (lastGood < 0) return changed;
    const rawGood = lastGood; // before the pace limit: words the reciter jumped over are skips even while the cursor is still catching up
    if (opts.voiced !== undefined) { // the model sometimes completes text it has not heard yet: don't run ahead of the speaker
      const E0 = this.E, base = this.cl[Math.max(this.start, this.last + 1)]; let lg = lastGood;
      // once the reciter goes quiet, let the cursor catch up on the last words of an ayah (they are the ones that are still being finished)
      const endOf = e => !opts.tailOpen && (e >= this.N - 1 || (E0[e].ai !== undefined && E0[e].ai !== E0[e + 1].ai));
      while (lg > this.last && this.cl[lg + 1] - base > this.credit + PACE_SLACK + (endOf(lg) ? QUIET_BONUS : 0)) lg--;
      // never freeze: if the limit has blocked all progress for several passes while the transcript keeps matching further on, the reciter is really there
      if (lg <= this.last && rawGood > this.last) { if (++this.stuck >= STUCK) { lg = rawGood; this.stuck = 0; this.credit = PACE_SLACK * 2; } } else this.stuck = 0;
      lastGood = Math.max(lg, this.last);
      if (lastGood > this.last) this.credit = Math.max(0, this.credit - (this.cl[lastGood + 1] - base));
    }
    // a big forward leap in one pass is usually a repeated phrase elsewhere: require two consecutive passes to agree
    if (lastGood - nxt > m + 3) {
      const ok = this.cand >= 0 && Math.abs(lastGood - this.cand) <= 1;
      this.cand = lastGood; if (!ok) return changed;
    }
    this.cand = -1;
    this.passGood = lastGood;

    if (opts.score) this.acoustic(diag, m, rawGood, lastGood, opts);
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
      const e = x.e; if (this.fin[e]) continue;
      if (e > lastGood && x.d === 0) continue; // ahead of the speaker
      if (x.d === 0) { // exact match. It only counts as really heard (okConf) when the transcript goes on past it: the model completes text it never heard at its tail
        if (this.okSeen[e] < 250) this.okSeen[e]++;
        if (x.h <= m - 1 - CONFIRM) { if (this.okConf[e] < 250) this.okConf[e]++; if (this.st[e] >= ST.LETTER && this.okAfter[e] < 250) this.okAfter[e]++; }
        continue; }
      const closedTail = x.h === m - 1 && !opts.tailOpen; // the reciter finished this word and went quiet
      if (e > lastGood && !(closedTail && e === lastGood + 1)) continue;
      const a = E[e].n, b = H[x.h];
      // a word at the window edge may be a cut-off fragment of the right word: don't judge those
      const sa = skel(a), sb = skel(b), prev = e > 0 ? skel(E[e - 1].n) : '';
      if (x.h === 0 && opts.headCut && (sb.length <= 2 || sa.includes(sb) || prev.includes(sb))) continue;
      if (x.h === m - 1 && opts.tailOpen) continue;
      if (e > lastGood && skel(a).startsWith(sb)) continue; // unfinished word
      const letterLike = x.d <= GOOD && Math.abs(a.length - b.length) <= 1 && Math.min(a.length, b.length) >= 3;
      if (this.bad[e] < 250) this.bad[e]++;
      if (x.d < this.bestD[e]) { this.bestD[e] = x.d; this.badKind[e] = letterLike ? ST.LETTER : ST.WRONG; this.heard[e] = b; }
    }
    for (const e of skips) if (e >= ptr && e < rawGood && !this.fin[e] && this.skipObs[e] < 250) this.skipObs[e]++;
    this.last = Math.max(this.last, lastGood);

    for (let e = Math.max(this.start, ptr); e <= Math.min(this.N - 1, lastGood); e++) if (!this.fin[e] && this.age[e] < 250) this.age[e]++;
    const verdict = e => {
      if ((this.acBad[e] >= AC_VOTES || (this.acBad[e] >= 1 && this.acWorst[e] < -5)) && this.acBad[e] > this.acOk[e]) { this.badKind[e] = ST.LETTER; return ST.LETTER; } // one very clear observation is enough (clean recitations never score below about -1)
      if (this.acOk[e] >= AC_VOTES && this.acOk[e] >= this.acBad[e]) return ST.OK; // the sound confirms it, whatever the transcript guessed // said, but not as written (heard by the sound, not the transcript)
      if (this.fBad[e] && !(this.acOk[e] >= AC_VOTES)) return this.badKind[e] || ST.LETTER; // settled transcript shows a different spelling
      if (this.fOk[e]) return ST.OK;
      // a word only counts as heard when the transcript goes on past it. An exact match at the very end of the transcript is often just the
      // model predicting the expected word before the reciter says it (or instead of what they said), so it must not wash out a real mistake.
      if (this.bad[e] >= BAD_VOTES && this.bad[e] > OKW * this.okSeen[e]) return this.badKind[e]; // clearly misheard far more often than heard right: the occasional exact pass is the model guessing, not you
      if (this.okSeen[e] && !this.okConf[e] && this.skipObs[e] >= SKIP_VOTES && !this.bad[e]) return ST.SKIPPED; // only ever 'heard' as the model's guess at the end of the transcript
      // a mistake already shown is only withdrawn by an exact match the transcript goes on past (not the model predicting the word at its tail)
      if (this.okSeen[e] && !(this.st[e] >= ST.LETTER && this.okAfter[e] < OK_AFTER)) return ST.OK;
      if (this.bad[e] >= BAD_VOTES) return this.badKind[e];
      if (this.skipObs[e] >= SKIP_VOTES && !this.bad[e]) return ST.SKIPPED;
      return ST.PENDING;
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
      if (v === ST.PENDING) v = (this.skipObs[e] >= 1 && !this.bad[e]) ? ST.SKIPPED : ST.OK;
      if (v !== this.st[e]) { this.st[e] = v; changed.push(e); }
      this.fin[e] = 1;
    }
    while (this.ptr < this.N && this.fin[this.ptr]) this.ptr++;
    return changed;
  }

  /** Acoustic check: the transcript can look right while the sound is not (the model leans on what it knows of the Quran).
   *  Forced-align the EXPECTED words with the audio and see how well each expected letter was really said. */
  acoustic(diag, m, rawGood, lastGood, opts) {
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
      if (r.min < AC_MIN || r.mean < AC_BAD) { if (this.acBad[e] < 250) this.acBad[e]++; if (this.acBad[e] === 1 || r.mean < (this.acWorst[e] ?? 0)) this.acWorst[e] = r.mean; }
      else if (r.min >= AC_OK && this.acOk[e] < 250) this.acOk[e]++;
    }
  }

  /** The reciter went back and repeats earlier words. Look at the last complete words they said (skipping any the model
   *  completed ahead of them): if they match text well behind the cursor, and not at the cursor, two passes must agree,
   *  then the cursor and the marks rewind to where the repeat starts. */
  checkRewind(H, opts) {
    const tn = opts.tailOpen ? H.length - 1 : H.length, E = this.E, open = opts.tailOpen && H.length > 0 ? H[H.length - 1] : '';
    if (tn < 2 || this.last - this.start < 4) { this.rwCand = -1; return null; }
    let p = -1, hEnd = -1, K = 3;
    // K=3: three exact words behind the cursor. K=2 (short ayat): two exact words, and the word said just before them is where the cursor is
    // (the reciter finished at the cursor, then started the earlier text again).
    for (K = 3; K >= 2 && p < 0; K--) {
      for (let h = (K === 2 && open.length >= 3 ? H.length : tn); h >= K; h--) { // walk back over any words the model completed ahead of the speaker
        let q = -1;
        const top = Math.min(this.N - K, this.last + 8);
        for (let c = top; c >= this.start; c--) { // nearest first
          let ex = 0; for (let t = 0; t < K; t++) { const hw = H[h - K + t]; if (E[c + t].n === hw || (h > tn && t === K - 1 && E[c + t].n.startsWith(hw))) ex++; }
          if (ex === K) { q = c; break; }
        }
        if (q < 0) break; // the latest words match nothing we know: could be a mistake, not a repeat
        if (q + K - 1 > this.last) continue; // ahead of the cursor: normal progress, or the model completing text it has not heard
        if (q + K - 1 >= this.last - (K === 3 ? 2 : 1)) { this.rwCand = -1; return null; } // at the cursor: reading normally
        if (K === 2) { const pv = H[h - 3]; if (!(pv && [-1, 0, 1, 2].some(d => E[this.last + d] && E[this.last + d].n === pv))) break; }
        p = q; hEnd = h; break;
      }
      if (p >= 0) break;
    }
    if (p < 0) { this.rwCand = -1; return null; }
    if (!(this.rwCand >= 0 && p >= this.rwCand - 1 && p <= this.rwCand + 8)) { this.rwCand = p; return null; }
    let rs = p, h = hEnd - K; while (rs > this.start && h > 0 && E[rs - 1].n === H[h - 1]) { rs--; h--; }
    const changed = [], old = this.last;
    for (let e = rs; e <= Math.min(this.N - 1, old); e++) {
      if (this.st[e] >= ST.LETTER && this.fin[e]) continue; // a mistake already made stays counted, even when the reciter goes back
      if (this.st[e] !== ST.PENDING) changed.push(e);
      this.st[e] = ST.PENDING; this.fin[e] = 0; this.okSeen[e] = 0; this.okConf[e] = 0; this.acBad[e] = 0; this.acOk[e] = 0; this.fOk[e] = 0; this.fBad[e] = 0; this.okAfter[e] = 0; this.bad[e] = 0; this.skipObs[e] = 0; this.age[e] = 0; this.badKind[e] = 0; this.bestD[e] = 9; this.heard[e] = '';
    }
    this.ptr = Math.min(this.ptr, rs); this.last = rs - 1; this.cand = -1; this.rwCand = -1; this.credit = PACE_SLACK * 2; // re-follow from the repeat start, paced by the voice
    this.rewound = { from: rs, to: old };
    return changed;
  }

  jump(idx) { this.ptr = this.start = idx; this.last = idx - 1; this.credit = PACE_SLACK * 2; this.voicedTotal = 0; }
  closeOut() {
    for (let e = this.ptr; e <= this.last && e < this.N; e++) if (!this.fin[e]) {
      let v = (this.acBad[e] >= 1 && this.acWorst[e] < -5 && this.acBad[e] > this.acOk[e]) ? ST.LETTER : (this.bad[e] >= BAD_VOTES && this.bad[e] > OKW * this.okSeen[e]) ? this.badKind[e] : this.okSeen[e] ? ST.OK : this.bad[e] >= 2 ? this.badKind[e] : this.skipObs[e] >= 2 ? ST.SKIPPED : this.st[e] === ST.PENDING ? ST.OK : this.st[e];
      this.st[e] = v; this.fin[e] = 1;
    }
  }
  stats() {
    let ok = 0, letter = 0, wrong = 0, skipped = 0;
    for (let e = this.start; e < this.N; e++) { if (!this.fin[e]) continue; const s = this.st[e]; if (s === ST.OK) ok++; else if (s === ST.LETTER) letter++; else if (s === ST.WRONG) wrong++; else if (s === ST.SKIPPED) skipped++; }
    return { ok, letter, wrong, skipped, total: ok + letter + wrong + skipped };
  }
}
