// Numbers behind the gallery's written takeaways (sample setting, pooling, alpha 0.05, looks every 1%).
import { readFileSync } from 'node:fs';
import { RankCS, permutation } from '../js/rcs.js';
const man = JSON.parse(readFileSync(new URL('../data/manifest.json', import.meta.url)));
for (const d of man.filter(m => m.gallery)) {
  const buf = Buffer.from(readFileSync(new URL('../data/' + d.file, import.meta.url), 'utf8'), 'base64'), M = d.models.length, N = d.items;
  const u = new Uint16Array(buf.buffer, buf.byteOffset, N * M), x = Float64Array.from(u, v => v / d.scale);
  const mean = Array.from({ length: M }, (_, j) => { let s = 0; for (let i = 0; i < N; i++) s += x[i * M + j]; return s / N; });
  const rows = [];
  for (const seed of [1, 2, 3, 4, 5]) {
    const seq = new RankCS(M, 0.05, { N: null, method: 'pooling' }), perm = permutation(N, seed), every = Math.round(N / 100);
    let rep;
    for (let t = 0; t < N; t++) { seq.observe(x.subarray(perm[t] * M, perm[t] * M + M)); if ((t + 1) % every === 0 || t + 1 === N) rep = seq.report(); }
    const best = [...rep.L.keys()].filter(j => rep.L[j] === 1);
    const lead = Math.max(...mean), gap = lead - Math.min(...best.map(j => mean[j]));
    const orgs = [...new Set(best.map(j => d.orgs[j]))];
    // the largest score gap between two models that is NOT certified, and the smallest gap that IS certified
    let maxOpen = 0, minCert = 1;
    for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) {
      if (j === l || mean[j] <= mean[l]) continue;
      const g = mean[j] - mean[l];
      if (rep.D[j * M + l]) minCert = Math.min(minCert, g); else maxOpen = Math.max(maxOpen, g);
    }
    rows.push({ seed, best: best.length, gap: 100 * gap, orgs: orgs.length, orgList: orgs.join('/'), maxOpen: 100 * maxOpen, minCert: 100 * minCert });
  }
  console.log(d.benchmark.padEnd(10), rows.map(r => `s${r.seed}: #1 ${r.best} from ${r.orgs} devs, gap ${r.gap.toFixed(1)}, largest open gap ${r.maxOpen.toFixed(1)}, smallest certified ${r.minCert.toFixed(1)}`).join('\n           '));
  console.log('           seed 1 developers:', rows[0].orgList);
}
