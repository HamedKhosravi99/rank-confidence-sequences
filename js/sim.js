// Simulations for the page: the peeking experiment (E1 of the paper) and the three-model explainer.
// Fixed-sample comparators follow code/experiments/peeking.py: Holm over the M(M-1) one-sided
// paired tests (z-test and exact McNemar), recomputed at every look.
import { Wealth, Exact, rng } from './rcs.js';

function erfc(x) { // Numerical Recipes erfcc, fractional error below 1.2e-7
  const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 +
    t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}
export const normSf = x => 0.5 * erfc(x / Math.SQRT2);

const LF = [0];
const lf = n => { while (LF.length <= n) LF.push(LF[LF.length - 1] + Math.log(LF.length)); return LF[n]; };
// P(Bin(n, 1/2) >= w). Values at or below n/2 are at least 1/2 and never rejected, so 1 stands in.
export function binomSfHalf(w, n) {
  if (n === 0 || w <= 0) return 1;
  if (w > n) return 0;
  if (2 * w <= n) return 1;
  const base = lf(n) - n * Math.LN2;
  let s = 0;
  for (let i = w; i <= n; i++) {
    const term = Math.exp(base - lf(i) - lf(n - i));
    s += term;
    if (term < 1e-17 * s) break;
  }
  return s;
}

// Holm step-down; returns the number of rejections among p (any rejection is wrong when all are tied).
export function holmRejects(p, alpha) {
  const k = p.length, s = Float64Array.from(p).sort();
  let n = 0;
  while (n < k && s[n] <= alpha / (k - n)) n++;
  return n;
}

export function normal(r) { // Box-Muller
  let u = 0; while (u === 0) u = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

// One run of the peeking experiment with all models tied (logistic ability a, item difficulty N(0,1)).
// Returns which procedures made a false statement at some look.
export function peekRun(seed, { M = 6, a = 0.5, n = 2000, looks = 200, alpha = 0.05, exact }) {
  const r = rng(seed), w = new Wealth(M, { N: null, bet: 'mixture' });
  exact.reset();
  const step = n / looks, P = M * M;
  const s1 = new Float64Array(P), s2 = new Float64Array(P), win = new Int32Array(P);
  const x = new Float64Array(M);
  const out = { z: false, mcnemar: false, ours: false };
  const pz = new Float64Array(M * (M - 1)), pm = new Float64Array(M * (M - 1));
  for (let t = 1; t <= n; t++) {
    const d = normal(r), p = 1 / (1 + Math.exp(-(a - d)));
    for (let j = 0; j < M; j++) x[j] = r() < p ? 1 : 0;
    w.update(x);
    for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) {
      if (j === l) continue;
      const q = j * M + l, z = x[j] - x[l];
      s1[q] += z; s2[q] += z * z; if (z > 0) win[q]++;
    }
    if (t % step !== 0) continue;
    let i = 0;
    for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) {
      if (j === l) continue;
      const q = j * M + l, mean = s1[q] / t, v = Math.max(s2[q] - t * mean * mean, 0) / Math.max(t - 1, 1);
      pz[i] = normSf(v > 0 ? Math.sqrt(t) * mean / Math.sqrt(v) : 0);
      pm[i] = binomSfHalf(win[q], win[q] + win[l * M + j]);
      i++;
    }
    if (holmRejects(pz, alpha)) out.z = true;
    if (holmRejects(pm, alpha)) out.mcnemar = true;
    const D = exact.update(w.logWealth());
    if (D.some(v => v)) out.ours = true;
  }
  return out;
}

// Holm over the M(M-1) one-sided paired tests, as a dominance matrix (D[j*M+l] = 1: j certified above l).
export function holmDominance(p, M, alpha) {
  const idx = [];
  for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) if (j !== l) idx.push(j * M + l);
  idx.sort((a, b) => p[a] - p[b]);
  const D = new Uint8Array(M * M), k = idx.length;
  for (let n = 0; n < k; n++) { if (p[idx[n]] <= alpha / (k - n)) D[idx[n]] = 1; else break; }
  return D;
}

// One simulated run seen two ways at every look: fixed-sample rank intervals (Holm over paired
// z-tests, recomputed at each look) and the rank confidence sequence (exact test, mixture bet).
// Abilities a give the true ranks; items have a logistic difficulty, as in the paper's E1.
export function duelRun(seed, { a = [1, 1, 0.6, 0.6, 0.2, -0.2], n = 2000, looks = 200, alpha = 0.05, exact }) {
  const M = a.length, r = rng(seed), w = new Wealth(M, { N: null, bet: 'mixture' });
  exact.reset();
  const step = n / looks, P = M * M, s1 = new Float64Array(P), s2 = new Float64Array(P), x = new Float64Array(M);
  const sum = new Float64Array(M), trueRank = a.map(v => 1 + a.filter(u => u > v).length);
  const ranks = D => { const L = new Int8Array(M).fill(1), U = new Int8Array(M).fill(M); for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) if (D[j * M + l]) { L[l]++; U[j]--; } return { L, U }; };
  const wrong = D => { let k = 0; for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) if (D[j * M + l] && !(a[j] > a[l])) k++; return k; };
  const frames = [];
  for (let t = 1; t <= n; t++) {
    const d = normal(r);
    for (let j = 0; j < M; j++) { x[j] = r() < 1 / (1 + Math.exp(-(a[j] - d))) ? 1 : 0; sum[j] += x[j]; }
    w.update(x);
    for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) if (j !== l) { const q = j * M + l, z = x[j] - x[l]; s1[q] += z; s2[q] += z * z; }
    if (t % step !== 0) continue;
    const pz = new Float64Array(P).fill(1);
    for (let q = 0; q < P; q++) {
      if (q % (M + 1) === 0) continue;
      const mean = s1[q] / t, v = Math.max(s2[q] - t * mean * mean, 0) / Math.max(t - 1, 1);
      pz[q] = normSf(v > 0 ? Math.sqrt(t) * mean / Math.sqrt(v) : 0);
    }
    const Dz = holmDominance(pz, M, alpha), Do = exact.update(w.logWealth());
    frames.push({ t, fixed: ranks(Dz), ours: ranks(Do), wrongFixed: wrong(Dz), wrongOurs: wrong(Do), mean: Array.from(sum, v => v / t) });
  }
  return { frames, trueRank, a, n };
}
