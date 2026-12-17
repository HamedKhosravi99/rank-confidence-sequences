// What the method certifies on each HELM Capabilities benchmark (used to write the gallery text).
import { readFileSync } from 'node:fs';
import { RankCS, permutation, topK } from '../js/rcs.js';
const man = JSON.parse(readFileSync('data/manifest.json'));
for (const d of man.filter(m => m.gallery)) {
  const buf = Buffer.from(readFileSync('data/' + d.file, 'utf8'), 'base64'), M = d.models.length, N = d.items;
  const u = new Uint16Array(buf.buffer, buf.byteOffset, N * M), x = Float64Array.from(u, v => v / d.scale);
  for (const finite of [false, true]) {
    const runs = [];
    for (const seed of [1, 2, 3, 4, 5]) {
      const seq = new RankCS(M, 0.05, { N: finite ? N : null, method: 'pooling' }), perm = permutation(N, seed), every = Math.round(N / 100);
      let rep, half;
      for (let t = 0; t < N; t++) { seq.observe(x.subarray(perm[t] * M, perm[t] * M + M)); if ((t + 1) % every === 0 || t + 1 === N) { rep = seq.report(); if (!half && t + 1 >= N / 2) half = rep; } }
      const best = [...rep.L].filter(l => l === 1).length, cert = rep.D.reduce((s, v) => s + v, 0);
      runs.push({ best, cert, tiers: Math.max(...rep.tier), t3in: topK(rep.L, rep.U, 3).filter(v => v === 1).length, halfCert: half.D.reduce((s, v) => s + v, 0) });
    }
    const mean = k => (runs.reduce((s, r) => s + r[k], 0) / runs.length).toFixed(1), pairs = M * (M - 1) / 2;
    const means = Array.from({ length: M }, (_, j) => { let s = 0; for (let i = 0; i < N; i++) s += x[i * M + j]; return s / N; });
    const top = means.map((v, j) => [v, d.models[j]]).sort((a, b) => b[0] - a[0]).slice(0, 4).map(([v, n]) => `${n} ${(100 * v).toFixed(1)}`).join('; ');
    console.log(`${d.benchmark.padEnd(10)} ${finite ? 'finite' : 'stream'} N=${N}: could-be-#1 ${runs.map(r => r.best).join('/')} | certified ${mean('cert')} of ${pairs} (${(100 * mean('cert') / pairs).toFixed(0)}%), half ${(100 * mean('halfCert') / pairs).toFixed(0)}% | tiers ${mean('tiers')} | top-3 certified in ${mean('t3in')}${finite ? '' : '\n   top: ' + top}`);
  }
}
