// Find the first run of the side-by-side panel in which the fixed-sample method errs at several looks.
import { Exact } from '../js/rcs.js';
import { duelRun } from '../js/sim.js';
const exact = new Exact(6, 0.05);
let shown = 0, errs = 0, oursErr = 0;
for (let seed = 1; seed <= 300; seed++) {
  const run = duelRun(seed, { exact });
  const looksF = run.frames.filter(f => f.wrongFixed > 0).length, looksO = run.frames.filter(f => f.wrongOurs > 0).length;
  if (looksF) errs++; if (looksO) oursErr++;
  if (looksF >= 4 && !looksO && shown < 5) { console.log(`seed ${seed}: fixed wrong at ${looksF} looks (first at ${run.frames.find(f => f.wrongFixed).t} items); ours never`); shown++; }
}
console.log(`over 300 runs: fixed-sample wrong at some look in ${(100 * errs / 300).toFixed(1)}%, ours in ${(100 * oursErr / 300).toFixed(1)}%`);
