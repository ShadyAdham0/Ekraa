// End-to-end test of the tracking: runs the real js/app.js (with js/asr.js, js/tracker.js and js/judge.js) on a recording, behind a stub page and
// on a simulated clock. Faster than real time, and a slow phone is reproduced by making each pass take longer.
//   node tools/simulate.mjs rec.wav SURAH[:AYAH] [--pass 100] [--free] [--truth said.json] [--words] [--json]
//        [--light 750] [--model file.onnx] [--js DIR] [--app FILE] [--cache DIR]
//   --pass N   one recognition pass takes N ms (100: a PC, 1500: a slow phone); N,M: every tenth pass takes M (a hot or busy phone).
//              Sound that arrives meanwhile waits for it, as in the browser (the model blocks the page). --free: the model runs
//              elsewhere (the Android app), so sound keeps being delivered during a pass
//   --light N  a slow device may change to the light model by itself, as in the app; its passes take N ms. Without this the full one stays
//   --js DIR   test another copy of the js folder; --app FILE: another copy of app.js, with all other modules from the js folder
//   --cache DIR keeps the model's answers, so repeated runs are fast
//   --truth    what was really said, in order: [{ a, w, t0, t1, ok }] (ayah, word from 0, start and end in seconds, said as written?)
// It prints how the cursor moved: rewind (the reciter went back), leap (left something out), jump (js/app.js looked the place up, or a
// button), page (js/app.js moved it on between two passes); says: a message on the page.
// From code: simulate(float32, { surah, ayah, ayat, passMs, free, light, truth, infer, model, js, app, cache })
//   infer(wave) -> { text, T, V, lp, ph }  another model: letters (T x V) and, for the judge, sounds (T x 43), as log-probabilities
//   ayat [[surah, ayah], ...]              recite this list as if it were one surah (its number is 115)
// It needs from js/app.js: window.__app with R, Q and D; R.E, R.els and R.sess (tr, active, log); the button #mic.
import fs from 'node:fs'; import path from 'node:path'; import { createHash } from 'node:crypto'; import { registerHooks } from 'node:module'; import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), SR = 16000, CHUNK = 1024, TEST = 115; // CHUNK: js/mic-worklet.js

/* ---------- the simulated clock: events in order; what is late waits for the page, sound first ---------- */
let now = 0, ids = 0, busy = 0, cfg = {}; const queue = new Map(); // busy: model runs in progress, the clock stands still for them
const at = (t, fn, every = 0, sound = 0) => { queue.set(++ids, { t, fn, every, late: sound ? 0 : 1 }); return ids; };
const until = t => new Promise(r => at(t, r));
const working = async p => { busy++; try { return await p; } finally { busy--; } };
const settle = async () => { do await new Promise(setImmediate); while (busy); };
async function step() {
  let id = 0, e = null, w = 0;
  for (const [i, x] of queue) { const t = Math.max(x.t, now); if (!e || t < w || (t === w && (x.late < e.late || (x.late === e.late && x.t < e.t)))) { id = i; e = x; w = t; } }
  if (!e) return false;
  now = w;
  if (e.every) e.t += e.every * Math.max(1, Math.ceil((now - e.t) / e.every)); else queue.delete(id); // missed interval ticks are not made up
  e.fn(); await settle(); return true;
}

/* ---------- a stub page: just enough for js/app.js ---------- */
const noop = () => {}, seen = new Map(), listeners = {};
class El {
  constructor() { this.dataset = {}; this.style = { setProperty: noop }; this.innerHTML = ''; const c = this.cls = new Set(), el = this;
    this.classList = { contains: x => c.has(x), remove: (...x) => x.forEach(y => c.delete(y)), add: (...x) => x.forEach(y => { c.add(y); el.onmark?.(y); }), toggle(x, on = !c.has(x)) { on ? this.add(x) : c.delete(x); return on; } }; }
  removeAttribute(a) { delete this.dataset[a.replace('data-', '')]; }
  getBoundingClientRect() { return { top: 0, bottom: 0, height: 0 }; }
  querySelector() { return new El(); }
  querySelectorAll() { return []; }
  closest() { return null; }
}
for (const f of ['addEventListener', 'appendChild', 'setAttribute', 'scrollIntoView', 'scrollTo', 'animate', 'pause', 'remove']) El.prototype[f] = noop;
const $ = s => seen.get(s) || (seen.set(s, new El()), seen.get(s)), count = s => $('#mf').innerHTML.split(s).length - 1;
const def = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
def('window', globalThis); def('self', globalThis);
def('document', { querySelector: $, addEventListener: noop, removeEventListener: noop, createElement: () => new El(), documentElement: new El(), head: new El(),
  querySelectorAll: s => Array.from({ length: s === '.w[data-k]' ? count('data-k="') : s === '.ay' ? count('class="ay"') : 0 }, () => new El()) });
def('location', { hash: '', search: '', hostname: 'localhost', protocol: 'http:', href: 'http://localhost/' });
def('localStorage', { getItem: () => JSON.stringify({ settings: { sfx: false, saveAudio: false, engine: 2, light: cfg.light ? undefined : false } }), setItem: noop });
def('navigator', { hardwareConcurrency: 4, storage: { getDirectory: noop } });
def('addEventListener', (k, f) => { listeners[k] = f; });
def('performance', { now: () => now });
def('setTimeout', (f, ms = 0) => at(now + ms, f)); def('clearTimeout', i => queue.delete(i));
def('setInterval', (f, ms) => at(now + ms, f, ms)); def('clearInterval', i => queue.delete(i)); def('cancelAnimationFrame', noop);
def('fetch', async u => { // only files of the app; the helper, the logs and everything online are "not there"
  let f = String(u).replace(/\?.*$/, '').replace(/^.*\/(data|models)\//, (_, d) => path.join(ROOT, d) + path.sep);
  if (f.endsWith('.onnx')) f = model(f.includes('-light'));
  if (!path.isAbsolute(f) || !fs.existsSync(f)) return new Response('null', { status: 404 });
  let b = fs.readFileSync(f);
  if (cfg.ayat && path.dirname(f) === path.join(ROOT, 'data')) { // the test surah
    const d = JSON.parse(b), S = d.surahs, quran = f.endsWith('quran.json');
    S[quran ? TEST - 1 : TEST] = quran ? { ...S[0], n: TEST, ayahs: cfg.ayat.map(([s, a], i) => ({ ...S[s - 1].ayahs[a - 1], i: i + 1 })) } : cfg.ayat.map(([s, a]) => S[s][a - 1]);
    b = JSON.stringify(d);
  }
  return new Response(b, { headers: { 'content-length': String(b.length) } });
});
class NoWorker { postMessage(m) { this.onmessage?.({ data: { id: m.id, ok: true, ready: true, stored: false } }); } } // no second model
Object.defineProperty(globalThis, 'Worker', { get: () => NoWorker, set: noop }); // onnxruntime puts Node's own Worker there

/* ---------- the model and the microphone ---------- */
const model = light => (!light && cfg.model) || (light ? ['ekraa-light'] : ['ekraa', 'quran-asr-small']).map(n => path.join(ROOT, `models/${n}.int8.onnx`)).find(f => fs.existsSync(f)); // (the last one only has letters)
const whose = light => { const f = model(light), s = fs.statSync(f); return `${path.basename(f)} ${s.size} ${Math.round(s.mtimeMs)}`; }; // part of the name of every kept answer: a replaced model starts afresh
let mods = null;
async function modules(dir) {
  if (mods?.dir === dir) return mods;
  if (mods) throw new Error('one js folder per process');
  const url = f => pathToFileURL(path.join(dir, f)).href, ort = await import(url('../vendor/ort.wasm.min.mjs')); // the same copy js/asr.js uses
  ort.env.wasm.wasmBinary = fs.readFileSync(path.join(ROOT, 'vendor/ort-wasm-simd-threaded.wasm'));
  const asr = await import(url('asr.js')), tracker = await import(url('tracker.js')), P = asr.Recognizer.prototype;
  const run = P.run ? 'run' : 'infer', own = P[run], load = P.load, kept = {}; // (older copies of js/asr.js have no run)
  const bundled = light => kept[light] ||= Object.assign(new (class extends asr.Recognizer {})(), { [run]: own, id: whose(light), async answer(x, ...rest) { // the models themselves, each loaded when it is first needed
    if (!this.ready && whose(light) !== this.id) throw new Error('the model file was replaced meanwhile, start again');
    await (this.ready ||= load.call(this, undefined, light)); return this[run](x, ...rest);
  } });
  // the model goes on from what it kept in mind of the pass before. When that pass's answer came from the disk, it is made up for first
  const work = async (m, p) => { if (p.prev && !p.prev.state) await work(m, p.prev); const { state, ...out } = await m.answer(p.x, p.frames, p.prev?.state, p.from, p.to); p.state = state; p.prev = null; return out; };
  P.load = async function (_, light = false) { if (light && cfg.light) await until(now + 3000); this.light = light; this.pace = 0; this.phone = !!cfg.free; this.forget?.(); }; // the light one is fetched while the reciter goes on
  P[run] = async function (x, frames, prev = null, from = 0, to = 0) { // one pass: the answer of the model, and the time it takes
    const m = bundled(!!this.light), t0 = now, k = cfg.passes.push(t0), ms = [this.light ? cfg.light : cfg.passMs].flat(), took = k % 10 ? ms[0] : ms.at(-1);
    const wave = cfg.infer && frames ? this.buf.slice(Math.round((this.len - frames * 160) / 640) * 640, this.len) : x.slice(); // the sound these features are of
    const p = { x: wave, frames, prev, from, to }; p.name = prev ? createHash('sha1').update(`${prev.name} ${from} ${to}`).update(new Uint8Array(prev.x.buffer)).digest('hex') : ''; // (all the passes before it)
    const out = await working(cfg.infer ? cached(wave, cfg.infer, 'custom') : cached(wave, () => work(m, p), `${frames ? 'features' : 'letters'} ${m.id} ${p.name}`));
    if (cfg.infer) this.forget?.(); // (another model has no memory: it is given all of the window every time)
    if (cfg.free) await until(t0 + took); else now = Math.max(now, t0 + took);
    return { ...out, state: p };
  };
  asr.Mic.prototype.start = async function (onChunk, onLevel) {
    const w = cfg.wave, t0 = cfg.t0 = now; let i = 0;
    const next = () => {
      const c = w.slice(i, i += CHUNK); let s = 0; for (const v of c) s += v * v;
      onChunk(c); onLevel(Math.sqrt(s / Math.max(1, c.length)), c.length / SR);
      if (i < w.length) this.ev = at(t0 + (i + CHUNK) / SR * 1000, next, 0, 1); else cfg.ended = true;
    };
    this.ev = at(t0 + CHUNK / SR * 1000, next, 0, 1);
  };
  asr.Mic.prototype.stop = function () { queue.delete(this.ev); cfg.ended = true; };
  const T = tracker.Tracker.prototype, { jump, update } = T, where = e => { const x = cfg.R.E[e]; return x ? `${x.ai + 1}:${x.wi}` : e < 0 ? 'start' : 'end'; };
  const log = (type, from, e) => cfg.log({ type, from: where(from), to: where(e), e });
  T.jump = function (i) { log('jump', this.last, i); jump.call(this, i); this.own = this.last; };
  T.update = function (...x) { // (page: js/app.js itself moved the cursor since the last pass, because its judge is further on)
    if (this.own !== undefined && this.own !== this.last) log('page', this.own, this.last);
    const r = update.apply(this, x), b = this.rewound, f = this.leapt; if (b) log('rewind', b.to, b.from); if (f) log('leap', f.from - 1, f.to); this.own = this.last; return r;
  };
  const app = cfg.app ? pathToFileURL(path.resolve(cfg.app)).href : url('app.js');
  if (cfg.app) registerHooks({ resolve: (s, c, next) => next(s.startsWith('.') && c.parentURL === app ? url(s) : s, c) }); // its imports come from the js folder
  return mods = { dir, app, judge: await import(url('judge.js')).catch(() => null) }; // (older copies have none)
}
/** A model answer, kept on disk under the hash of what the model was given. */
async function cached(x, fn, tag) {
  if (!cfg.cache) return fn(x);
  const h = createHash('sha1').update(tag).update(new Uint8Array(x.buffer, x.byteOffset, x.byteLength)).digest('hex'), f = path.join(cfg.cache, h.slice(0, 2), h);
  const read = b => { const n = b.readUInt32LE(0), o = JSON.parse(b.toString('utf8', 4, 4 + n)), q = Float32Array.from(new Int16Array(b.buffer.slice(b.byteOffset + 4 + n, b.byteOffset + b.length)), v => v / 1000), k = o.T * o.V; if (o.T) { o.lp = q.subarray(0, k); if (q.length > k) o.ph = q.subarray(k); } return o; };
  try { return read(fs.readFileSync(f)); } catch {}
  const { lp = [], ph = [], ...o } = await fn(x), j = Buffer.from(JSON.stringify(o)), n = Buffer.alloc(4), pack = a => Buffer.from(Int16Array.from(a, v => Math.max(-32000, Math.round(v * 1000))).buffer); n.writeUInt32LE(j.length);
  const b = Buffer.concat([n, j, pack(lp), pack(ph)]); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); return read(b);
}

/* ---------- one recitation ---------- */
const MARKS = ['ok', 'wait', 'letter', 'wrong', 'skip', 'sperr'], BAD = { letter: 'mistake', wrong: 'mistake', sperr: 'mistake', skip: 'skip' };
export async function simulate(wave, opts = {}) {
  now = 0; cfg = { passMs: 100, ayah: 1, ...opts, wave, passes: [], ended: false, t0: 0 }; // the same recording always meets the same passes
  if (cfg.ayat) cfg.surah = TEST;
  const events = [], sec = t => +((t - cfg.t0) / 1000).toFixed(2); cfg.log = e => events.push({ t: sec(now), ...e });
  await modules(path.resolve(cfg.js || path.join(ROOT, 'js')));
  Object.defineProperty($('#toast'), 'innerHTML', { configurable: true, get: () => '', set: v => cfg.log({ type: 'says', text: v.replace(/<[^>]*>/g, '') }) });
  if (!globalThis.__app) { await import(mods.app); await settle(); await settle(); }
  const app = globalThis.__app; if (!app) throw new Error('js/app.js did not start');
  if (cfg.ayat || app.testAyat) { // the test surah is another one now: its text, and the sounds the judge expects
    app.Q._fw = null; app.testAyat = cfg.ayat; await app.Q.load();
    mods.judge?.setRef(...await Promise.all(['/models/judge/phonemes.json', '/data/phonemes.json'].map(f => fetch(f).then(r => r.json()))));
  }
  Object.assign(app.D, { sessions: [], mistakes: {}, days: {} });
  location.hash = `#/read/${cfg.surah}/${cfg.ayah}/recite`; await listeners.hashchange(); await settle();
  const R = cfg.R = app.R, marks = R.els.map(() => []), cursor = [];
  R.els.forEach((el, e) => { el.onmark = c => { if (MARKS.includes(c) && marks[e].at(-1)?.c !== c) marks[e].push({ t: sec(now), c }); }; });
  $('#mic').onclick(); await settle();
  const sess = R.sess, tr = sess.tr;
  while (R.sess) { // until the reciter stops (the end of the recording) or the app does
    if (cfg.ended && sess.active) { $('#mic').onclick(); await settle(); if (!R.sess) break; }
    if (!await step()) throw new Error('nothing left to happen');
    if (cursor.at(-1)?.[1] !== tr.last) cursor.push([sec(now), tr.last]);
  }
  for (const k of [...queue.keys()]) queue.delete(k);
  return report({ R, tr, marks, cursor, events, passes: cfg.passes.length, log: sess.log, summary: app.D.sessions.at(-1), notebook: Object.keys(app.D.mistakes) }, cfg.truth);
}
/** Per word: what is shown at the end, when it was first marked and how long after it was said; and, when the truth is known, what is wrong. */
function report({ R, tr, marks, ...r }, said) {
  const words = R.E.map((x, e) => ({ e, a: x.ai + 1, w: x.wi, n: x.n, state: BAD[MARKS.find(c => c !== 'ok' && c !== 'wait' && R.els[e].cls.has(c))] || (R.els[e].cls.has('ok') ? 'ok' : R.els[e].cls.has('wait') ? 'wait' : ''), heard: tr.heard[e] || undefined, marked: marks[e][0]?.t, marks: marks[e] }));
  // delays: from the end of a word to its first mark; early: marked before it was begun; back: time until a return was followed; notListed: shown as a mistake, but not in the notebook
  const out = { words, ...r, delays: [], early: [], back: [], lost: 0, notListed: words.filter(x => (x.state === 'mistake' || x.state === 'skip') && !r.notebook.includes(`${R.s.n}:${x.a}:${x.w + 1}`)).map(x => x.e) };
  const err = out.wrong = { falseMistakes: [], falseSkips: [], missedMistakes: [], missedSkips: [], unread: [], falseJumps: [], notFollowed: [] };
  if (!said) return out;
  const U = said.map(u => ({ ...u, e: words.findIndex(x => x.a === u.a && x.w === u.w) }));
  const bad = new Set(U.filter(u => u.ok === false).map(u => u.e)), ok = new Set(U.map(u => u.e)), first = Math.min(...ok), top = Math.max(...ok);
  for (const x of words) {
    if (x.e < first || x.e > top) { if (x.state) err.falseMistakes.push(x.e); continue; }
    const want = bad.has(x.e) ? 'mistake' : ok.has(x.e) ? 'ok' : 'skip', got = x.state === 'wait' ? 'ok' : x.state;
    if (got === want) continue;
    if (want === 'mistake') err.missedMistakes.push(x.e); else if (want === 'skip') err.missedSkips.push(x.e);
    else (got === 'mistake' ? err.falseMistakes : got === 'skip' ? err.falseSkips : err.unread).push(x.e);
  }
  for (const u of U) { const x = words[u.e]; if (x.spoken === undefined) { x.spoken = u.t1; if (x.marked !== undefined) { out.delays.push(x.delay = +(x.marked - u.t1).toFixed(2)); if (x.marked < u.t0) out.early.push(x.e); } } }
  // each time the reciter went back (4 words or more) the cursor should follow; and whenever it moves by itself, the reciter has to be there
  const moves = r.events.filter(x => /rewind|jump|leap/.test(x.type));
  for (const m of moves) { const u = U.findLast(x => x.t0 <= m.t); if (!u || m.e > u.e + 2 || m.e < u.e - 10) err.falseJumps.push(`${m.t}: ${m.from} -> ${m.to}`); }
  for (let i = 1; i < U.length; i++) if (U[i].e <= U[i - 1].e - 4) {
    const m = moves.find(m => m.t >= U[i].t0 && m.t <= U[i].t0 + 15 && m.e >= U[i].e - 2 && m.e <= U[i].e + 8);
    if (m) out.back.push(+(m.t - U[i].t0).toFixed(2)); else err.notFollowed.push(`${U[i].t0} -> ${U[i].a}:${U[i].w}`);
  }
  // lost: seconds in which the cursor was nowhere near (3 words) anything said in the last 4 s
  for (let t = 4, k = 0, c = -1; t < U.at(-1).t1; t += 0.5) {
    while (k < r.cursor.length && r.cursor[k][0] <= t) c = r.cursor[k++][1];
    if (!U.some(u => u.t1 <= t && u.t1 > t - 4 && Math.abs(u.e - c) <= 3) && U.some(u => u.t1 <= t && u.t1 > t - 4)) out.lost += 0.5;
  }
  return out;
}

export function readWav(f) { // 16-bit or float, mono, 16 kHz
  const b = fs.readFileSync(f); let o = 12, fmt = 1;
  for (; o + 8 <= b.length; o += 8 + b.readUInt32LE(o + 4) + (b.readUInt32LE(o + 4) & 1)) {
    const id = b.toString('latin1', o, o + 4), n = Math.min(b.readUInt32LE(o + 4), b.length - o - 8), d = o + 8;
    if (id === 'fmt ') { fmt = b.readUInt16LE(d); if (b.readUInt32LE(d + 4) !== SR || b.readUInt16LE(d + 2) !== 1) throw new Error('needs a 16 kHz mono WAV'); }
    if (id === 'data') return fmt === 3 ? new Float32Array(b.buffer.slice(b.byteOffset + d, b.byteOffset + d + n)) : Float32Array.from(new Int16Array(b.buffer.slice(b.byteOffset + d, b.byteOffset + d + (n & ~1))), v => v / 32768);
  }
  throw new Error('no sound in ' + f);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = process.argv.slice(2), opt = k => { const i = arg.indexOf('--' + k); return i < 0 ? undefined : arg.splice(i, 2)[1]; }, flag = k => { const i = arg.indexOf('--' + k); if (i >= 0) arg.splice(i, 1); return i >= 0; };
  const o = { passMs: (opt('pass') || '100').split(',').map(Number), light: +opt('light') || 0, model: opt('model'), js: opt('js'), app: opt('app'), cache: opt('cache'), free: flag('free') }, tf = opt('truth'), showWords = flag('words'), asJson = flag('json');
  const [file, where] = arg; if (!file || !where) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport ')[0].replace(/^\/\/ ?/gm, '')); process.exit(1); }
  const [surah, ayah = 1] = where.split(':').map(Number), r = await simulate(readWav(file), { ...o, surah, ayah, truth: tf && JSON.parse(fs.readFileSync(tf)) });
  if (asJson) console.log(JSON.stringify(r)); else {
    if (showWords) for (const w of r.words) if (w.state || w.spoken) console.log(`${w.a}:${w.w}`.padEnd(8), (w.state || '-').padEnd(8), String(w.marked ?? '').padStart(7), (w.delay === undefined ? '' : (w.delay >= 0 ? '+' : '') + w.delay).padStart(7), w.n, w.heard ? '(heard ' + w.heard + ')' : '');
    for (const e of r.events) console.log(String(e.t).padStart(7), e.type, e.text || `${e.from ?? ''} -> ${e.to ?? ''}`);
    const n = s => r.words.filter(w => w.state === s).length, d = r.delays.slice().sort((a, b) => a - b);
    console.log(`${r.passes} passes; ok ${n('ok')}, mistakes ${n('mistake')}, skipped ${n('skip')}, waiting ${n('wait')}` + (d.length ? `; marked ${d[d.length >> 1]} s after being said (90%: ${d[Math.floor(d.length * 0.9)]})` : ''), tf ? JSON.stringify(r.wrong) : '');
  }
  process.exit(0);
}
