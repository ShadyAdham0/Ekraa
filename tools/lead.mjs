// How far the cursor runs ahead of the voice: letters ahead of "constant pace over the voiced time" (relative metric for tuning)
import fs from 'node:fs'; import { fileURLToPath } from 'node:url';
globalThis.fetch = async u => ({ json: async () => JSON.parse(fs.readFileSync(fileURLToPath(u), 'utf8')) });
const { Quran } = await import('../js/data.js'); const { Tracker } = await import('../js/tracker.js');
const q = await new Quran().load();
const REC = JSON.parse(fs.readFileSync(new URL('./passes3.json', import.meta.url), 'utf8'));
let tot = 0, mx = 0, n = 0;
for (const k of Object.keys(REC)) {
  const E = []; q.surah(REC[k].s).ayahs.forEach((a, ai) => a.words.forEach(w => { if (w.n) E.push({ n: w.n, ai }); }));
  const t = new Tracker(E, 0), P = REC[k].passes, V = P.reduce((s, p) => s + (p.v || 0), 0); let cv = 0, lm = 0;
  P.forEach(p => { cv += p.v || 0; t.update(p.t, { headCut: p.h, tailOpen: p.o, voiced: p.v }); const got = t.cl[t.last + 1], exp = t.cl[E.length] * cv / V; const lead = got - exp; if (lead > lm) lm = lead; tot += Math.max(0, lead); n++; });
  mx = Math.max(mx, lm); if (process.argv[2]) console.log(k, 'max lead letters', lm.toFixed(1));
}
console.log('mean lead', (tot / n).toFixed(2), 'max lead', mx.toFixed(1));
