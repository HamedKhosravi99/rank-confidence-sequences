// Compare the JavaScript port with the Python package on the cases of check_engine.py.
import { readFileSync } from 'node:fs';
import { RankCS, rankIntervals } from '../js/rcs.js';

const cases = JSON.parse(readFileSync(new URL('./check_cases.json', import.meta.url)));
let bad = 0;
for (const c of cases) {
  const { M, n } = c;
  const seq = new RankCS(M, 0.05, { N: c.population ? n : null, method: c.method, bet: c.bet });
  let li = 0, maxLw = 0, dMismatch = 0;
  for (let t = 0; t < n; t++) {
    if (c.retire_k !== null) { let a = 0; for (const v of seq.active) a += v; if (a <= 1) break; }
    seq.observe(c.x.slice(t * M, (t + 1) * M));
    if ((t + 1) % c.every === 0 || t + 1 === n) {
      const rep = seq.report(), ref = c.looks[li++];
      for (let p = 0; p < M * M; p++) {
        if (p % (M + 1) === 0) continue;
        maxLw = Math.max(maxLw, Math.abs(rep.lw[p] - ref.lw[p]));
        if (rep.D[p] !== ref.D[p]) dMismatch++;
      }
      if (rep.failed !== ref.failed) dMismatch++;
      if (c.retire_k !== null) {
        const { L, U } = rankIntervals(rep.D, M), k = c.retire_k;
        for (let j = 0; j < M; j++) if (seq.active[j] && (U[j] <= k || L[j] > k)) seq.retire(j);
      }
    }
  }
  const ok = dMismatch === 0 && maxLw < 1e-8 && li === c.looks.length && seq.wealth.evaluations === c.evaluations;
  if (!ok) bad++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name.padEnd(28)} looks ${li}/${c.looks.length} D mismatches ${dMismatch} max |dlogW| ${maxLw.toExponential(1)} evals ${seq.wealth.evaluations}/${c.evaluations}`);
}
process.exit(bad ? 1 : 0);
