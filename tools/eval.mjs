// Mutation test: for every position, make the expected text differ from what was recited and see if the tracker notices.
import fs from 'node:fs'; import { fileURLToPath } from 'node:url';
globalThis.__P = process.env.P ? JSON.parse(process.env.P) : undefined;
globalThis.fetch = async u => ({ json: async () => JSON.parse(fs.readFileSync(fileURLToPath(u), 'utf8')) });
const { Quran } = await import('../js/data.js'); const { Tracker, ST } = await import('../js/tracker.js');
const q = await new Quran().load();
const REC = JSON.parse(fs.readFileSync(new URL('./passes3.json', import.meta.url), 'utf8'));
const base = s => { const E = []; q.surah(s).ayahs.forEach((a, ai) => a.words.forEach((w, wi) => { if (w.n) E.push({ n: w.n, ai, wi }); })); return E; };
const swap = { ص: 'س', س: 'ص', ث: 'س', ذ: 'ز', ض: 'د', ط: 'ت', ظ: 'ز', ح: 'ه', ع: 'ء', ق: 'ك', ك: 'ق', غ: 'خ' };
const FILL = ['سلام', 'كتاب', 'قريب', 'رسول', 'جنات'];
function run(scen, E) { const t = new Tracker(E, 0); for (const p of REC[scen].passes) t.update(p.t, { headCut: p.h, tailOpen: p.o, voiced: p.v }); t.closeOut(); return t; }
const res = { sub: [0, 0, 0], skip: [0, 0, 0], letter: [0, 0, 0] }; // [cases, detected, collateral]
const fails = [];
for (const [scen, { s }] of Object.entries(REC)) {
  const E0 = base(s);
  for (let k = 0; k < E0.length; k++) {
    // wrong word
    { const E = E0.slice(); E[k] = { ...E[k], n: FILL[k % 5] }; const t = run(scen, E); res.sub[0]++; if (t.st[k] === ST.WRONG || t.st[k] === ST.LETTER) res.sub[1]++; else fails.push(['sub', scen, k, E0[k].n]); for (let i = 0; i < E.length; i++) if (i !== k && t.st[i] >= ST.LETTER) { res.sub[2]++; break; } }
    // reciter skipped a word (expected has an extra word)
    { const E = E0.slice(); E.splice(k, 0, { n: FILL[k % 5], ai: 0, wi: 0 }); const t = run(scen, E); res.skip[0]++; if (t.st[k] === ST.SKIPPED) res.skip[1]++; else fails.push(['skip', scen, k, E0[k].n, t.st[k]]); for (let i = 0; i < E.length; i++) if (i !== k && t.st[i] >= ST.LETTER) { res.skip[2]++; break; } }
    // single-letter pronunciation swap
    { const w = E0[k].n; const ix = [...w].findIndex(c => swap[c]); if (ix >= 0) { const E = E0.slice(); E[k] = { ...E[k], n: w.slice(0, ix) + swap[w[ix]] + w.slice(ix + 1) }; const t = run(scen, E); res.letter[0]++; if (t.st[k] >= ST.LETTER) res.letter[1]++; else fails.push(['letter', scen, k, w]); for (let i = 0; i < E.length; i++) if (i !== k && t.st[i] >= ST.LETTER) { res.letter[2]++; break; } } }
  }
}
for (const [k, [n, d, c]] of Object.entries(res)) console.log(k.padEnd(7), `cases ${n}  detected ${d} (${Math.round(100 * d / n)}%)  cases with other words wrongly flagged: ${c}`);
let cf = 0; for (const scen of Object.keys(REC)) { const t = run(scen, base(REC[scen].s)); cf += [...t.st].filter(x => x >= ST.LETTER).length; } console.log('clean-run false positives:', cf);
if (process.argv[2] === '-v') console.log(fails.slice(0, 60).map(f => f.join(' ')).join('\n'));
