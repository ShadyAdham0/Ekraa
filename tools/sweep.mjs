import { spawnSync } from 'node:child_process';
const grid = [];
for (const SUBBAD of [1.0, 1.2]) for (const INS of [1.1, 1.3, 1.6]) for (const SKIP of [0.7, 0.9]) grid.push({ SUBBAD, INS, SKIP, FWD_COST: 0.6 });
for (const g of grid) {
  const r = spawnSync('node', ['tools/eval.mjs'], { env: { ...process.env, P: JSON.stringify(g) }, encoding: 'utf8' });
  const m = [...r.stdout.matchAll(/detected (\d+) \((\d+)%\)/g)].map(x => +x[2]); const fp = r.stdout.match(/false positives: (\d+)/)[1];
  const wf = [...r.stdout.matchAll(/flagged: (\d+)/g)].map(x => +x[1]).reduce((a, b) => a + b, 0);
  console.log(JSON.stringify(g), 'sub/skip/letter', m.join('/'), 'FP', fp, 'collateral', wf);
}
