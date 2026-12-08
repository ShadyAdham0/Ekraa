// The spelling judge, on this device: the Muaalem phoneme model (int8 ONNX, ~611 MB) run with onnxruntime-web in a
// worker, and the same comparison as helper/judge.py. The model is downloaded once and kept in the browser's storage.
import * as ort from '../vendor/ort.wasm.min.mjs';

ort.env.wasm.wasmPaths = new URL('../vendor/', import.meta.url).href;
ort.env.wasm.numThreads = 1; // several threads inside a worker hang onnxruntime-web 1.20 at session creation; one thread is reliable

let MODEL = new URL('../models/judge/judge.web.onnx', import.meta.url).href; // tools/fix_judge_for_web.py // or a download link from config.json ("judgeModel")
let session = null, vocab = null, REF = null;

/* ---------- features: the model's own (SeamlessM4T: 80 Kaldi mel bins, per-bin normalisation, frames in pairs) ---------- */
const WIN = Float64Array.from({ length: 400 }, (_, i) => Math.pow(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 399), 0.85));
const MEL = (() => { // [257][80] triangular filters on the Kaldi mel scale
  const mel = f => 1127 * Math.log(1 + f / 700), lo = mel(20), hi = mel(8000), n = 80;
  const pts = Array.from({ length: n + 2 }, (_, i) => lo + ((hi - lo) * i) / (n + 1));
  const bank = [];
  for (let k = 0; k < 257; k++) {
    const f = mel((16000 / 512) * k), row = new Float64Array(n);
    for (let m = 0; m < n; m++) row[m] = Math.max(0, Math.min((f - pts[m]) / (pts[m + 1] - pts[m]), (pts[m + 2] - f) / (pts[m + 2] - pts[m + 1])));
    bank.push(row);
  }
  return bank;
})();
function fft(re, im) { // in place, length 512
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k], j = i + k + len / 2;
        const vr = re[j] * cr - im[j] * ci, vi = re[j] * ci + im[j] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi; re[j] = ur - vr; im[j] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
function features(wave) {
  const N = wave.length < 400 ? 0 : 1 + Math.floor((wave.length - 400) / 160);
  if (N < 2) return null;
  const m = Array.from({ length: N }, () => new Float64Array(80));
  const re = new Float64Array(512), im = new Float64Array(512), fr = new Float64Array(400);
  for (let t = 0; t < N; t++) {
    let mean = 0;
    for (let i = 0; i < 400; i++) { fr[i] = wave[t * 160 + i] * 32768; mean += fr[i]; }
    mean /= 400;
    for (let i = 0; i < 400; i++) fr[i] -= mean;
    for (let i = 399; i > 0; i--) fr[i] -= 0.97 * fr[i - 1];
    fr[0] *= 0.03;
    re.fill(0); im.fill(0);
    for (let i = 0; i < 400; i++) re[i] = fr[i] * WIN[i];
    fft(re, im);
    const row = m[t];
    for (let k = 0; k < 257; k++) {
      const p = re[k] * re[k] + im[k] * im[k], b = MEL[k];
      if (p) for (let j = 0; j < 80; j++) if (b[j]) row[j] += p * b[j];
    }
    for (let j = 0; j < 80; j++) row[j] = Math.log(Math.max(1.192092955078125e-7, row[j]));
  }
  for (let j = 0; j < 80; j++) { // per mel bin: zero mean, unit variance (ddof = 1)
    let mu = 0; for (let t = 0; t < N; t++) mu += m[t][j]; mu /= N;
    let v = 0; for (let t = 0; t < N; t++) v += (m[t][j] - mu) ** 2; v /= N - 1;
    const sd = Math.sqrt(v + 1e-7); for (let t = 0; t < N; t++) m[t][j] = (m[t][j] - mu) / sd;
  }
  const T = Math.floor(N / 2), out = new Float32Array(T * 160);
  for (let r = 0; r < T; r++) { out.set(m[2 * r], r * 160); out.set(m[2 * r + 1], r * 160 + 80); }
  return { data: out, T };
}

async function phonemes(wave) {
  const f = features(wave);
  if (!f) return { text: '', probs: [] };
  const out = await session.run({
    input_features: new ort.Tensor('float32', f.data, [1, f.T, 160]),
    attention_mask: new ort.Tensor('int64', new BigInt64Array(f.T).fill(1n), [1, f.T]),
  });
  const lp = out.logprobs.data, [, F, V] = out.logprobs.dims;
  const ids = new Int32Array(F), best = new Float32Array(F);
  for (let t = 0; t < F; t++) { let b = 0, bv = -1e9; for (let v = 0; v < V; v++) { const q = lp[t * V + v]; if (q > bv) { bv = q; b = v; } } ids[t] = b; best[t] = Math.exp(bv); }
  let text = '', probs = [];
  for (let i = 0; i < F;) {
    let j = i, s = 0; while (j < F && ids[j] === ids[i]) { s += best[j]; j++; }
    if (ids[i] !== 0) { text += vocab[ids[i]]; probs.push(s / (j - i)); } // 0 = blank
    i = j;
  }
  return { text, probs };
}

/* ---------- the comparison, as in helper/judge.py ---------- */
const VOWELS = 'َُِ', HAMZA = 'ء', SURE = 0.9;
const HEAVY_LIGHT = new Set(['طت', 'صس', 'ضد', 'ظذ', 'قك']); // ط→ت ص→س ض→د ظ→ذ ق→ك
const norm1 = c => (c === 'ۥ' ? 'و' : c === 'ۦ' ? 'ي' : /[ڇۜـ ]/.test(c) ? '' : c);
function normConf(raw, probs) {
  let out = '', conf = [];
  for (let i = 0; i < raw.length; i++) {
    const c = norm1(raw[i]); if (!c) continue;
    const p = probs && i < probs.length ? probs[i] : 1;
    if (out && out[out.length - 1] === c) conf[conf.length - 1] = Math.min(conf[conf.length - 1], p); else { out += c; conf.push(p); }
  }
  return [out, conf];
}
function stripOpening(heard, ref) {
  let prev = Array.from({ length: heard.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i++) {
    const cur = [i];
    for (let j = 1; j <= heard.length; j++) cur.push(Math.min(prev[j - 1] + (ref[i - 1] !== heard[j - 1]), prev[j] + 1, cur[j - 1] + 1));
    prev = cur;
  }
  let j = 0; for (let k = 1; k < prev.length; k++) if (prev[k] < prev[j]) j = k;
  return prev[j] / ref.length < 0.3 ? j : 0; // characters to drop
}
function reference(s, a, w, back = 6, ahead = 40) {
  const ayat = REF.surahs[s], items = [];
  for (let ay = Math.max(1, a - 1); ay <= ayat.length; ay++) {
    const [full, ends] = ayat[ay - 1]; let st = 0;
    ends.forEach((e, i) => { items.push([ay, i, full.slice(st, e)]); st = e; });
    if (ay >= a && items.filter(x => x[0] > a || (x[0] === a && x[1] >= w)).length >= ahead) break;
  }
  let here = items.findIndex(x => x[0] > a || (x[0] === a && x[1] >= w)); if (here < 0) here = items.length - 1;
  const it = items.slice(Math.max(0, here - back), here + ahead); here = Math.min(here, back);
  let text = ''; const owner = [];
  it.forEach((x, i) => { text += x[2]; for (let k = 0; k < x[2].length; k++) owner.push(i); });
  const p0 = it.slice(0, here).reduce((n, x) => n + x[2].length, 0);
  return { text, owner, items: it, p0 };
}
function align(heard, ref, p0) {
  const n = heard.length, m = ref.length, W = m + 1;
  const D = new Float32Array((n + 1) * W), B = new Uint8Array((n + 1) * W);
  for (let j = 0; j <= m; j++) D[j] = j >= p0 ? (j - p0) * 0.12 : (p0 - j) * 0.08;
  for (let i = 1; i <= n; i++) {
    D[i * W] = D[0] + i; B[i * W] = 1;
    for (let j = 1; j <= m; j++) {
      let c = D[(i - 1) * W + j - 1] + (heard[i - 1] === ref[j - 1] ? 0 : 1), b = 0;
      if (D[(i - 1) * W + j] + 1 < c) { c = D[(i - 1) * W + j] + 1; b = 1; }
      if (D[i * W + j - 1] + 1 < c) { c = D[i * W + j - 1] + 1; b = 2; }
      D[i * W + j] = c; B[i * W + j] = b;
    }
  }
  let j = 0; for (let k = 1; k <= m; k++) if (D[n * W + k] < D[n * W + j]) j = k;
  const cost = D[n * W + j], end = j, ops = [];
  let i = n;
  while (i > 0) {
    const b = B[i * W + j];
    if (b === 0) { ops.push([j - 1, ref[j - 1], heard[i - 1], i - 1]); i--; j--; }
    else if (b === 1) { ops.push([j, '', heard[i - 1], i - 1]); i--; }
    else { ops.push([j - 1, ref[j - 1], '', i - 1]); j--; }
  }
  ops.reverse();
  return { ops, start: j, end, cost };
}
function judge(raw, probs, s, a, w) {
  let [heard, conf] = normConf(raw, probs);
  if (w === 0 || (a === 1 && w === 0)) {
    let cut = stripOpening(heard, REF.istiadha); heard = heard.slice(cut); conf = conf.slice(cut);
    if (s !== 1 && s !== 9 && a === 1 && w === 0) { cut = stripOpening(heard, REF.bismillah); heard = heard.slice(cut); conf = conf.slice(cut); }
  }
  const { text: ref, owner, items, p0 } = reference(s, a, w);
  if (heard.length < 3 || !ref) return { words: [], next: null, heard: raw };
  const { ops, start, end, cost } = align(heard, ref, p0), n = heard.length;
  if (end <= start || cost / Math.max(n, 1) > 0.65) return { words: [], next: null, heard: raw };
  const errs = {}, said = {}, covered = {}, sure = {};
  for (const [pos, r, h, hi] of ops) {
    const k = owner[Math.min(Math.max(pos, 0), owner.length - 1)];
    if (h) said[k] = (said[k] || '') + h;
    if (r) covered[k] = (covered[k] || 0) + 1;
    if (r === h) continue;
    if (hi >= n - 2 && (!h || !r)) continue; // a sound dropped or added right at the pause (as the PC judge does)
    if (hi <= 1 && !r && (h === HAMZA || VOWELS.includes(h))) continue; // hamza / vowel added when starting
    (errs[k] ||= []).push([r, h]);
    const c = h ? conf[hi] : Math.min(...(conf.slice(Math.max(hi, 0), hi + 2).length ? conf.slice(Math.max(hi, 0), hi + 2) : [1]));
    sure[k] = Math.max(sure[k] ?? 0, c);
  }
  const out = [], firstK = owner[start], lastK = owner[end - 1];
  let here = items.findIndex(x => x[0] > a || (x[0] === a && x[1] >= w)); if (here < 0) here = 0;
  let doneTo = null;
  for (let k = firstK; k <= lastK; k++) {
    const [ay, wi, ph] = items[k];
    if ((covered[k] || 0) < Math.max(1, 0.5 * ph.length) && (k === lastK || (k === firstK && k < here))) continue; // a sliver of an edge word
    const bad = errs[k] || [], soft = bad.length === 1 && HEAVY_LIGHT.has(bad[0][0] + bad[0][1]);
    out.push({ a: ay, w: wi, ok: !bad.length, unsure: !!bad.length && (sure[k] ?? 1) < SURE, conf: Math.round((sure[k] ?? 1) * 100) / 100, soft, letters: soft ? bad[0] : null, expected: ph, heard: said[k] || '', n: bad.length });
    doneTo = k;
  }
  let skipped = [];
  if (firstK > here && firstK - here <= 12 && out.length >= 2 && out[0].ok && out[1].ok && cost / Math.max(n, 1) < 0.25)
    for (let k = here; k < firstK; k++) if (!(s === 1 && items[k][0] === 1)) skipped.push({ a: items[k][0], w: items[k][1] }); // al-Fatiha: its bismillah is optional
  let next = null;
  if (doneTo !== null) next = doneTo + 1 < items.length ? { a: items[doneTo + 1][0], w: items[doneTo + 1][1] } : { a: items[doneTo][0], w: items[doneTo][1] + 1 };
  return { words: out, skipped, next, heard: raw };
}

/* ---------- loading: download once, keep it on the device (origin private file system: made for large files) ---------- */
const FILE = 'judge.web.onnx', OLD = ['judge.int8.onnx'];
const BUNDLED = self.location.hostname === 'appassets.androidplatform.net'; // the Android app carries the model inside it
async function stored() {
  if (BUNDLED) return { bundled: true };
  try { const f = await (await (await navigator.storage.getDirectory()).getFileHandle(FILE)).getFile(); return f.size > 100e6 ? f : null; } catch { return null; }
}
async function modelBytes(report) {
  if (BUNDLED) return new Uint8Array(await (await fetch(MODEL)).arrayBuffer());
  let f = await stored();
  if (!f) {
    const net = await fetch(MODEL);
    if (!net.ok) throw new Error('could not download the judge model (' + net.status + ')');
    const total = +net.headers.get('content-length') || 611e6;
    const dir = await navigator.storage.getDirectory();
    const part = await dir.getFileHandle(FILE + '.part', { create: true }), out = await part.createWritable();
    const rd = net.body.getReader(); let got = 0;
    try {
      for (;;) { const { done, value } = await rd.read(); if (done) break; await out.write(value); got += value.length; report({ downloading: got / total }); }
      await out.close();
    } catch (e) { try { await out.abort(); } catch {} throw e; }
    if (got < total * 0.99) throw new Error('the download was cut off, try again');
    await part.move(FILE); // only a complete download gets the real name
    for (const n of OLD) await dir.removeEntry(n).catch(() => {});
    f = await stored();
  }
  return new Uint8Array(await f.arrayBuffer());
}
async function load(report) {
  if (session) return;
  [vocab, REF] = await Promise.all([
    fetch(new URL('../models/judge/phonemes.json', import.meta.url)).then(r => r.json()),
    fetch(new URL('../data/phonemes.json', import.meta.url)).then(r => r.json()),
  ]);
  const bytes = await modelBytes(report);
  report({ preparing: true });
  session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
}

let chain = Promise.resolve();
self.onmessage = e => {
  const { id, type } = e.data;
  if (e.data.model) MODEL = new URL(e.data.model, self.location.href).href;
  const reply = (msg, extra) => self.postMessage({ id, ...msg }, extra || []);
  chain = chain.then(async () => {
    try {
      if (type === 'status') reply({ ok: true, ready: !!session, stored: !!(await stored()), bundled: BUNDLED });
      else if (type === 'load') { await load(p => reply({ progress: p })); reply({ ok: true, ready: true }); }
      else if (type === 'forget') { session = null; const d = await navigator.storage.getDirectory(); for (const n of [FILE, FILE + '.part', ...OLD]) await d.removeEntry(n).catch(() => {}); reply({ ok: true }); }
      else if (type === 'judge') {
        if (!session) await load(() => {});
        const t0 = performance.now(), ph = await phonemes(e.data.wave);
        reply({ ok: true, result: judge(ph.text, ph.probs, e.data.s, e.data.a, e.data.w), ms: Math.round(performance.now() - t0) });
      }
    } catch (err) { reply({ ok: false, error: String(err?.message || err) }); }
  });
};
