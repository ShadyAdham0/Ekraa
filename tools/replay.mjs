// Offline replay of recorded recognizer passes through the tracker (fast tuning / regression test)
import fs from 'node:fs'; import { fileURLToPath } from 'node:url';
globalThis.fetch = async u => ({ json: async () => JSON.parse(fs.readFileSync(fileURLToPath(u), 'utf8')) });
const { Quran } = await import('../js/data.js'); const { Tracker, ST } = await import('../js/tracker.js');
const q = await new Quran().load();
const REC = JSON.parse(fs.readFileSync(new URL('./passes3.json', import.meta.url), 'utf8'));
function build(s) { const E = []; q.surah(s).ayahs.forEach((a, ai) => a.words.forEach((w, wi) => { if (w.n) E.push({ n: w.n, ai, wi }); })); return E; }
function run(name, scen, mutate) {
  let E = build(REC[scen].s); if (mutate) E = mutate(E);
  const t = new Tracker(E, 0);
  for (const p of REC[scen].passes) t.update(p.t, { headCut: p.h, tailOpen: p.o, voiced: p.v });
  t.closeOut();
  const sym = ['.', 'o', '~', 'X', 'S'];
  const line = [...t.st].map(s => sym[s]).join('');
  console.log(name.padEnd(28), line, JSON.stringify(t.stats()));
  return t;
}
console.log('--- clean (expect all o) ---');
for (const k of Object.keys(REC)) run(k, k);
console.log('--- wrong word at 8 (fatiha) ---');
run('fatiha E8=سلام', 'fatiha', E => { E = E.slice(); E[8] = { ...E[8], n: 'سلام' }; return E; });
run('fatiha E13=كتاب', 'fatiha', E => { E = E.slice(); E[13] = { ...E[13], n: 'كتاب' }; return E; });
console.log('--- expected has extra word (reciter skipped it) ---');
run('fatiha +extra@10', 'fatiha', E => { E = E.slice(); E.splice(10, 0, { n: 'سلام', ai: 2, wi: 9 }); return E; });
run('nas +extra@5', 'nas', E => { E = E.slice(); E.splice(5, 0, { n: 'قريب', ai: 1, wi: 0 }); return E; });
console.log('--- letter swap ---');
run('fatiha E21 الصرط→السرط', 'fatiha', E => { E = E.slice(); E[18] = { ...E[18], n: 'السرط' }; return E; });
run('ikhlas E4 الصمد→الثمد', 'ikhlas', E => { E = E.slice(); E[4] = { ...E[4], n: 'الثمد' }; return E; });
