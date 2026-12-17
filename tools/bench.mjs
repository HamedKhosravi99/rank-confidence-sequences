import { readFileSync } from 'node:fs';
import { RankCS, topK, permutation, tiers } from '../js/rcs.js';
const man = JSON.parse(readFileSync('data/manifest.json'));
function load(id) {
  const d = man.find(m => m.id === id), buf = Buffer.from(readFileSync('data/' + d.file, 'utf8'), 'base64'), M = d.models.length, B = (M + 7) >> 3;
  const x = new Float64Array(d.items * M);
  for (let i = 0; i < d.items; i++) for (let j = 0; j < M; j++) x[i * M + j] = (buf[i * B + (j >> 3)] >> (j & 7)) & 1;
  return { x, M, N: d.items };
}
function run(id, { retireK = null, seed = 1, method = 'auto' } = {}) {
  const { x, M, N } = load(id), perm = permutation(N, seed), every = Math.max(1, Math.round(N / 100));
  const seq = new RankCS(M, 0.05, { N, method });
  const t0 = Date.now(); let rep, half;
  for (let t = 0; t < N; t++) {
    if (retireK) { let a = 0; for (const v of seq.active) a += v; if (a <= 1) break; }
    seq.observe(x.subarray(perm[t] * M, perm[t] * M + M));
    if ((t + 1) % every === 0 || t + 1 === N) {
      rep = seq.report();
      if (t + 1 === Math.round(N / 2)) half = rep;
      if (retireK) { const s = topK(rep.L, rep.U, retireK); s.forEach((v, j) => { if (v !== 0 && seq.active[j]) seq.retire(j); }); }
    }
  }
  const cert = a => a.D.reduce((s, v) => s + v, 0);
  console.log(id, retireK ? `retire top-${retireK}` : 'monitor', `${((Date.now() - t0) / 1000).toFixed(1)}s`,
    'cost', (100 * seq.wealth.evaluations / (M * N)).toFixed(1) + '%', 'certified half', half ? cert(half) : '-', 'end', cert(rep),
    'tiers half', half && half.tier ? Math.max(...half.tier) : '-');
}
run('mmlu_top20');
run('mmlu_top20', { retireK: 3 });
run('mmlu_all', { retireK: 3 });
