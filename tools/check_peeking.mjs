// Live peeking simulation against the paper's 5000-run results (six tied models, 2000 items).
import { readFileSync } from 'node:fs';
import { Exact } from '../js/rcs.js';
import { peekRun } from '../js/sim.js';
const res = JSON.parse(readFileSync(new URL('../data/results.json', import.meta.url))).peeking;
const exact = new Exact(6, 0.05), R = Number(process.argv[2] || 400);
for (const looks of [1, 20, 200]) {
  const t0 = Date.now(), c = { z: 0, mcnemar: 0, ours: 0 };
  for (let s = 0; s < R; s++) { const o = peekRun(1000 + s, { looks, exact }); for (const k in c) c[k] += o[k]; }
  const i = res.looks.indexOf(looks), m = res.scenarios.all_tied.methods;
  console.log(`looks ${looks}: z ${(100*c.z/R).toFixed(1)}% (paper ${(100*m.holm_ztest[i].p).toFixed(1)}), McNemar ${(100*c.mcnemar/R).toFixed(1)}% (paper ${(100*m.holm_mcnemar[i].p).toFixed(1)}), ours ${(100*c.ours/R).toFixed(1)}% (paper ${(100*m.ours_exact[i].p).toFixed(1)})  ${((Date.now()-t0)/R).toFixed(1)} ms/run`);
}
