// Real-time Quran recognizer: Kaldi fbank (JS) -> quran-asr-small (Conformer-CTC, int8 ONNX) -> greedy CTC.
// Runs fully on-device with onnxruntime-web (WASM).
import * as ort from '../vendor/ort.wasm.min.mjs';

ort.env.wasm.wasmPaths = new URL('../vendor/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;

const SR = 16000, SHIFT = 160, LEN = 400, NFFT = 512, NBINS = 80;
const EPS = 1.1920929e-7;
const VOCAB = ['', ...'ءابتثجحخدذرزسشصضطظعغفقكلمنهوي', ' '];

/* ---------- Kaldi fbank, identical to the training recipe ---------- */
const mel = f => 1127 * Math.log(1 + f / 700);
const BANKS = (() => { // sparse triangular filters
  const bins = NFFT / 2, width = SR / NFFT, lo = mel(20), hi = mel(SR / 2 - 400), d = (hi - lo) / (NBINS + 1);
  const banks = [];
  for (let b = 0; b < NBINS; b++) {
    const l = lo + b * d, c = lo + (b + 1) * d, r = lo + (b + 2) * d, w = [], start = { v: -1 };
    for (let i = 0; i < bins; i++) {
      const m = mel(width * i);
      let v = 0;
      if (m > l && m < r) v = m <= c ? (m - l) / (c - l) : (r - m) / (r - c);
      if (v > 0) { if (start.v < 0) start.v = i; w.push(v); }
    }
    banks.push({ s: start.v, w: Float32Array.from(w) });
  }
  return banks;
})();
const WINDOW = Float32Array.from({ length: LEN }, (_, i) => Math.pow(0.5 - 0.5 * Math.cos(2 * Math.PI * i / (LEN - 1)), 0.85));
const COS = new Float32Array(NFFT / 2), SIN = new Float32Array(NFFT / 2);
for (let i = 0; i < NFFT / 2; i++) { COS[i] = Math.cos(2 * Math.PI * i / NFFT); SIN[i] = -Math.sin(2 * Math.PI * i / NFFT); }
const REV = (() => { const r = new Uint16Array(NFFT), bits = Math.log2(NFFT);
  for (let i = 0; i < NFFT; i++) { let x = i, y = 0; for (let b = 0; b < bits; b++) { y = (y << 1) | (x & 1); x >>= 1; } r[i] = y; } return r; })();
const re = new Float32Array(NFFT), im = new Float32Array(NFFT), pw = new Float32Array(NFFT / 2);

function fft() { // in-place radix-2 on re/im (already bit-reversed)
  for (let size = 2; size <= NFFT; size <<= 1) {
    const half = size >> 1, step = NFFT / size;
    for (let i = 0; i < NFFT; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half;
        const tr = re[b] * COS[k] - im[b] * SIN[k], ti = re[b] * SIN[k] + im[b] * COS[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
}

export function fbank(wave) {
  const n = wave.length, T = Math.floor((n + SHIFT / 2) / SHIFT);
  const out = new Float32Array(T * NBINS), fr = new Float32Array(LEN);
  for (let t = 0; t < T; t++) {
    const base = t * SHIFT + SHIFT / 2 - LEN / 2;
    let mean = 0;
    for (let i = 0; i < LEN; i++) {
      let k = base + i;
      if (k < 0) k = -k - 1;
      if (k >= n) k = 2 * n - 1 - k;
      k = k < 0 ? 0 : k >= n ? n - 1 : k;
      fr[i] = wave[k]; mean += fr[i];
    }
    mean /= LEN;
    for (let i = 0; i < LEN; i++) fr[i] -= mean;
    for (let i = LEN - 1; i > 0; i--) fr[i] = (fr[i] - 0.97 * fr[i - 1]) * WINDOW[i];
    fr[0] = fr[0] * (1 - 0.97) * WINDOW[0];
    for (let i = 0; i < NFFT; i++) { const s = REV[i]; re[i] = s < LEN ? fr[s] : 0; im[i] = 0; }
    fft();
    for (let i = 0; i < NFFT / 2; i++) pw[i] = re[i] * re[i] + im[i] * im[i];
    for (let b = 0; b < NBINS; b++) {
      const { s, w } = BANKS[b]; let a = 0;
      for (let i = 0; i < w.length; i++) a += pw[s + i] * w[i];
      out[t * NBINS + b] = Math.log(a < EPS ? EPS : a);
    }
  }
  return { feats: out, frames: T };
}

/* ---------- Recognizer ---------- */
export class Recognizer {
  constructor() { this.session = null; this.buf = new Float32Array(SR * 40); this.len = 0; this.total = 0; }

  async load(onProgress) {
    if (this.session) return;
    const url = new URL('../models/quran-asr-small.int8.onnx', import.meta.url).href;
    const res = await fetch(url);
    if (!res.ok) throw new Error('model file missing');
    const size = +res.headers.get('content-length') || 36081762, reader = res.body.getReader(), parts = [];
    let got = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onProgress?.(Math.min(1, got / size)); }
    const bytes = new Uint8Array(got); let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
    this.session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    await this.infer(new Float32Array(SR)); // warm-up
  }

  reset() { this.len = 0; this.total = 0; this.floor = 0; }
  /** forget everything older than the last `sec` seconds (the reciter restarted: old speech must not leak into the window) */
  cutFrom(sec) { this.floor = Math.max(this.floor || 0, this.len - Math.round(sec * SR)); }
  feed(chunk) {
    if (this.len + chunk.length > this.buf.length) { // keep newest 25 s
      const keep = SR * 25, sh = this.len - keep; this.buf.copyWithin(0, sh, this.len); this.len = keep; this.floor = Math.max(0, (this.floor || 0) - sh);
    }
    this.buf.set(chunk, this.len); this.len += chunk.length; this.total += chunk.length;
  }
  tail(sec) { return this.buf.subarray(Math.max(this.floor || 0, this.len - Math.round(sec * SR)), this.len); }
  rms(sec) { const t = this.tail(sec); let e = 0; for (let i = 0; i < t.length; i++) e += t[i] * t[i]; return Math.sqrt(e / Math.max(1, t.length)); }

  /** true when speech is active at the very start of the last `win` seconds (the window cuts a word in half) */
  headCut(win) {
    const n = Math.min(this.len - (this.floor || 0), Math.round(win * SR)); if (n < SR) return false;
    const a = this.len - n, h = Math.round(0.3 * SR); let eh = 0, ea = 0;
    for (let i = 0; i < n; i++) { const v = this.buf[a + i]; ea += v * v; if (i < h) eh += v * v; }
    const rh = Math.sqrt(eh / h), ra = Math.sqrt(ea / n);
    return rh > 0.012 && rh > 0.4 * ra;
  }

  async infer(wave) {
    const { feats, frames } = fbank(wave);
    if (frames < 8) return { text: '', frames: [] };
    const x = new ort.Tensor('float32', feats, [1, frames, NBINS]);
    const xl = new ort.Tensor('int64', BigInt64Array.from([BigInt(frames)]), [1]);
    const r = await this.session.run({ x, x_lens: xl });
    const lp = r.log_probs.data, V = VOCAB.length, T = r.log_probs.dims[1];
    const ids = new Int16Array(T); const conf = new Float32Array(T);
    for (let t = 0; t < T; t++) { let b = 0, bv = -1e9; for (let v = 0; v < V; v++) { const q = lp[t * V + v]; if (q > bv) { bv = q; b = v; } } ids[t] = b; conf[t] = Math.exp(bv); }
    let prev = -1, text = '';
    for (let t = 0; t < T; t++) { const id = ids[t]; if (id !== prev && id !== 0) text += VOCAB[id]; prev = id; }
    return { text: text.replace(/\s+/g, ' ').trim(), T, lp: lp.slice(0, T * V), V };
  }
  recognize(sec) { return this.infer(this.tail(sec)); }
}

/* ---------- Microphone (AudioWorklet, 16 kHz) ---------- */
export class Mic {
  async start(onChunk, onLevel) {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
    try { this.ctx = new AudioContext({ sampleRate: SR, latencyHint: 'interactive' }); } catch { this.ctx = new AudioContext(); }
    await this.ctx.audioWorklet.addModule(new URL('./mic-worklet.js', import.meta.url).href);
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, 'tap');
    const ratio = this.ctx.sampleRate / SR;
    this.node.port.onmessage = e => {
      let d = e.data;
      if (ratio !== 1) { // simple linear resample when the browser ignored sampleRate
        const n = Math.floor(d.length / ratio), o = new Float32Array(n);
        for (let i = 0; i < n; i++) { const p = i * ratio, k = Math.floor(p), f = p - k; o[i] = d[k] * (1 - f) + (d[Math.min(k + 1, d.length - 1)] * f); }
        d = o;
      }
      onChunk(d);
      if (onLevel) { let s = 0; for (let i = 0; i < d.length; i++) s += d[i] * d[i]; onLevel(Math.sqrt(s / d.length), d.length / SR); }
    };
    src.connect(this.node); // worklet has no output; nothing is played back
  }
  stop() {
    try { this.node?.disconnect(); } catch {}
    this.stream?.getTracks().forEach(t => t.stop());
    this.ctx?.close().catch(() => {});
    this.node = this.stream = this.ctx = null;
  }
}

/* ---------- Offline helper: decode an audio URL to 16 kHz mono (used for self-test) ---------- */
export async function decodeToMono16k(arrayBuffer) {
  const ctx = new OfflineAudioContext(1, 1, SR);
  const buf = await ctx.decodeAudioData(arrayBuffer);
  const off = new OfflineAudioContext(1, Math.ceil(buf.duration * SR), SR);
  const s = off.createBufferSource(); s.buffer = buf; s.connect(off.destination); s.start();
  return (await off.startRendering()).getChannelData(0);
}


/** Forced alignment (CTC Viterbi) of the EXPECTED words against the acoustic posteriors: how well was each expected letter really said?
 *  Returns, per word, {mean, min} of the best log-probability of its letters (0 = perfect, very negative = not said / said differently).
 *  The transcript alone can hide mistakes (the model leans on what it knows of the Quran); this looks at the sound itself. */
export function scoreWords(res, words) {
  const { lp, T, V } = res; if (!T || !words.length) return [];
  const ids = [], owner = []; // label sequence with word separators
  words.forEach((w, wi) => { if (wi) { ids.push(V - 1); owner.push(-1); } for (const ch of w) { const id = VOCAB.indexOf(ch); if (id > 0) { ids.push(id); owner.push(wi); } } });
  const L = ids.length, S = 2 * L + 1; if (!L || T < L) return words.map(() => null);
  const NEG = -1e9, lab = s => (s & 1 ? ids[s >> 1] : 0);
  const dp = new Float32Array(T * S).fill(NEG), bp = new Uint8Array(T * S);
  dp[0] = lp[0]; if (S > 1) dp[1] = lp[ids[0]];
  for (let t = 1; t < T; t++) for (let s = 0; s < S; s++) {
    const y = lab(s); let best = dp[(t - 1) * S + s], b = 0;
    if (s > 0 && dp[(t - 1) * S + s - 1] > best) { best = dp[(t - 1) * S + s - 1]; b = 1; }
    if (s > 1 && y !== 0 && y !== lab(s - 2) && dp[(t - 1) * S + s - 2] > best) { best = dp[(t - 1) * S + s - 2]; b = 2; }
    if (best > NEG / 2) { dp[t * S + s] = best + lp[t * V + y]; bp[t * S + s] = b; }
  }
  let s = S - 1; if (S > 1 && dp[(T - 1) * S + S - 2] > dp[(T - 1) * S + S - 1]) s = S - 2;
  if (dp[(T - 1) * S + s] < NEG / 2) return words.map(() => null);
  const lscore = new Float32Array(L).fill(-30), dev = new Float32Array(L), first = new Int32Array(L).fill(-1), lastF = new Int32Array(L).fill(-1);
  const stateAt = new Int32Array(T);
  for (let t = T - 1; t >= 0; t--) {
    stateAt[t] = s;
    if (s & 1) { const k = s >> 1, v = lp[t * V + ids[k]]; if (v > lscore[k]) lscore[k] = v; if (lastF[k] < 0) lastF[k] = t; first[k] = t; }
    s -= bp[t * S + s];
  }
  // frames where the best unconstrained path says something other than what the expected text needs (an extra or different sound) cost 'dev'
  const out = words.map(() => ({ sum: 0, n: 0, min: 0, dev: 0, k0: -1, k1: -1 }));
  for (let k = 0; k < L; k++) { const o = owner[k]; if (o < 0) continue; out[o].sum += lscore[k]; out[o].n++; out[o].min = Math.min(out[o].min, lscore[k]); if (out[o].k0 < 0) out[o].k0 = k; out[o].k1 = k; }
  for (const o of out) {
    if (o.k0 < 0) continue;
    const t0 = first[o.k0], t1 = lastF[o.k1];
    for (let t = t0; t <= t1; t++) { let mx = -1e9; for (let v = 0; v < V; v++) { const q = lp[t * V + v]; if (q > mx) mx = q; } const st = stateAt[t], y = lab(st); o.dev += Math.min(0, lp[t * V + y] - mx) ; }
  }
  return out.map(x => (x.n ? { mean: x.sum / x.n, min: x.min, dev: x.dev, f0: first[x.k0] / T, f1: (lastF[x.k1] + 1) / T } : null)); // f0/f1: where the word sits in the window (0..1)
}
