// Rank confidence sequences in the browser: a port of code/rcs (wealth.py, certify.py, report.py).
// No DOM here, so the same file runs in Node for the tests in project_page/tools/.
//
// Step 1. Betting wealth for every ordered pair (j, l): evidence that model j scores higher than l.
// Step 2. Certify dominances: exact closed test over weak orders (M <= 7), transitivity pooling,
//         or e-Bonferroni, each closed under transitivity.
// Step 3. Read rank intervals, top-k status and tiers off the certified set.
// Step 4. Retire a model once its question is answered; its pairs are frozen.

export const GRID = [0.03, 0.06, 0.12, 0.25, 0.5]; // mixture bet: average wealth of five fixed bets
export const MAX_EXACT = 7;

export class Wealth {
  // N = number of items for a fixed benchmark seen in random order; null for an i.i.d. stream.
  constructor(M, { N = null, bet = 'mixture', lam = 0.25, delta = 0.01 } = {}) {
    if (M < 2) throw new Error('need at least two models');
    this.M = M; this.N = N; this.bet = bet; this.lam = lam; this.delta = delta;
    this.t = 0; this.evaluations = 0;
    this.sum = new Float64Array(M * M);
    this.active = new Uint8Array(M).fill(1);
    if (bet === 'mixture') this.g = new Float64Array(GRID.length * M * M); // log-wealth of each grid bet
    else this.lw = new Float64Array(M * M);
  }
  retire(j) { this.active[j] = 0; }
  // x: scores of one item, length M, in [0, 1]; entries of retired models are ignored.
  update(x) {
    const { M, N, active, sum } = this;
    this.t += 1;
    if (N !== null && this.t > N) throw new Error('more items than the benchmark has');
    const live = [];
    for (let j = 0; j < M; j++) if (active[j]) live.push(j);
    this.evaluations += live.length;
    const rem = N === null ? 0 : N - this.t + 1, lo = -1 + this.delta;
    const K = GRID.length, MM = M * M, g = this.g, lw = this.lw, lam = this.lam;
    for (let a = 0; a < live.length; a++) {
      const j = live[a], xj = x[j];
      for (let c = 0; c < live.length; c++) {
        if (a === c) continue;
        const l = live[c], p = j * M + l, z = xj - x[l];
        let y = z;
        if (N !== null) {
          let b = -sum[p] / rem;
          b = b < lo ? lo : b > 1 ? 1 : b;
          y = (z - b) / (1 + b);
        }
        sum[p] += z;
        if (g) for (let i = 0; i < K; i++) g[i * MM + p] += Math.log1p(GRID[i] * y);
        else lw[p] += Math.log1p(lam * y);
      }
    }
  }
  // Log-wealth matrix. For the mixture it is log(mean of the grid wealths), equal to the
  // sequential update with the wealth-weighted bet.
  logWealth() {
    const { M } = this, out = new Float64Array(M * M);
    if (!this.g) { out.set(this.lw); }
    else {
      const K = GRID.length, MM = M * M, g = this.g, lk = Math.log(K);
      for (let p = 0; p < MM; p++) {
        let mx = -Infinity;
        for (let i = 0; i < K; i++) if (g[i * MM + p] > mx) mx = g[i * MM + p];
        let s = 0;
        for (let i = 0; i < K; i++) s += Math.exp(g[i * MM + p] - mx);
        out[p] = mx + Math.log(s) - lk;
      }
    }
    for (let j = 0; j < M; j++) out[j * M + j] = -Infinity;
    return out;
  }
}

// Transitive closure of a boolean M x M relation, as bitsets (Warshall).
export function closure(D, M) {
  const W = (M + 31) >>> 5, rows = new Uint32Array(M * W);
  for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) if (D[j * M + l]) rows[j * W + (l >>> 5)] |= 1 << (l & 31);
  for (let k = 0; k < M; k++) {
    const kw = k >>> 5, kb = 1 << (k & 31);
    for (let j = 0; j < M; j++) {
      if (rows[j * W + kw] & kb) for (let w = 0; w < W; w++) rows[j * W + w] |= rows[k * W + w];
    }
  }
  const out = new Uint8Array(M * M);
  for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) out[j * M + l] = (rows[j * W + (l >>> 5)] >>> (l & 31)) & 1;
  return out;
}

export class Bonferroni {
  constructor(M, alpha) { this.M = M; this.alpha = alpha; this.D = new Uint8Array(M * M); this.name = 'e-Bonferroni'; }
  update(lw) {
    const { M } = this, D = new Uint8Array(this.D), thr = Math.log(M * (M - 1) / this.alpha);
    for (let p = 0; p < M * M; p++) if (lw[p] >= thr) D[p] = 1;
    for (let j = 0; j < M; j++) D[j * M + j] = 0;
    this.D = closure(D, M);
    return this.D;
  }
  get failed() { return hasCycle(this.D, this.M); }
}

// Transitivity pooling: certify j > l once E_jl + sum_k min(E_jk, E_kl) >= M(M-1)/alpha.
export class Pooling {
  constructor(M, alpha) { this.M = M; this.alpha = alpha; this.D = new Uint8Array(M * M); this.name = 'transitivity pooling'; }
  update(lw) {
    const { M, D } = this, thr = M * (M - 1) / this.alpha, cap = Math.log(thr) + 1e-9;
    const w = new Float64Array(M * M);
    for (let p = 0; p < M * M; p++) w[p] = Math.exp(Math.min(lw[p], cap));
    for (let j = 0; j < M; j++) w[j * M + j] = 0;
    const hit = new Uint8Array(D);
    for (let j = 0; j < M; j++) {
      const rj = j * M;
      for (let l = 0; l < M; l++) {
        if (l === j || D[rj + l]) continue;
        let s = w[rj + l];
        for (let k = 0; k < M && s < thr; k++) {
          const a = w[rj + k], b = w[k * M + l];
          s += a < b ? a : b;
        }
        if (s >= thr) hit[rj + l] = 1;
      }
    }
    this.D = closure(hit, M);
    return this.D;
  }
  get failed() { return hasCycle(this.D, this.M); }
}

// All weak orders of M models as level vectors (higher level = better), ordered Bell many.
export function weakOrders(M) {
  let cur = [[0]];
  for (let m = 2; m <= M; m++) {
    const next = [];
    for (const v of cur) {
      const k = Math.max(...v) + 1;
      for (let lev = 0; lev < k; lev++) next.push([...v, lev]);
      for (let pos = 0; pos <= k; pos++) next.push([...v.map(x => (x >= pos ? x + 1 : x)), pos]);
    }
    cur = next;
  }
  return cur;
}

// Restricted closed test: an ordering survives while the mean wealth of the comparisons it
// denies (pairs j, l with v_j <= v_l) stays below 1/alpha.
export class Exact {
  constructor(M, alpha) {
    if (M > MAX_EXACT) throw new Error(`exact test supports up to ${MAX_EXACT} models`);
    this.M = M; this.alpha = alpha; this.name = 'exact closed test';
    const orders = weakOrders(M);
    this.levels = orders;
    this.n = orders.length;
    const start = new Int32Array(this.n + 1), idx = [];
    const ranks = new Int8Array(this.n * M);
    orders.forEach((v, i) => {
      for (let j = 0; j < M; j++) {
        let above = 0;
        for (let l = 0; l < M; l++) {
          if (l === j) continue;
          if (v[j] <= v[l]) idx.push(j * M + l);
          if (v[l] > v[j]) above++;
        }
        ranks[i * M + j] = 1 + above;
      }
      start[i + 1] = idx.length;
    });
    this.start = start; this.idx = Int32Array.from(idx); this.ranks = ranks;
    this.alive = new Uint8Array(this.n).fill(1);
    this.capFactor = M * (M - 1); // 1 / smallest weight: the all-tied order denies every pair
  }
  update(lw) {
    const { M, start, idx, alive } = this, cap = Math.log(this.capFactor / this.alpha) + 1e-9, inv = 1 / this.alpha;
    const w = new Float64Array(M * M);
    for (let p = 0; p < M * M; p++) w[p] = Math.exp(Math.min(lw[p], cap));
    for (let i = 0; i < this.n; i++) {
      if (!alive[i]) continue;
      let s = 0;
      for (let q = start[i]; q < start[i + 1]; q++) s += w[idx[q]];
      if (s / (start[i + 1] - start[i]) >= inv) alive[i] = 0;
    }
    return this.dominance();
  }
  dominance() {
    const { M, start, idx, alive } = this, possible = new Uint8Array(M * M), D = new Uint8Array(M * M);
    for (let i = 0; i < this.n; i++) if (alive[i]) for (let q = start[i]; q < start[i + 1]; q++) possible[idx[q]] = 1;
    for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) if (j !== l && !possible[j * M + l]) D[j * M + l] = 1;
    return D;
  }
  reset() { this.alive.fill(1); }
  // Mean capped wealth over the comparisons each ordering denies (an ordering dies at 1/alpha).
  orderMeans(lw) {
    const { M, start, idx } = this, cap = Math.log(this.capFactor / this.alpha) + 1e-9;
    const w = new Float64Array(M * M);
    for (let p = 0; p < M * M; p++) w[p] = Math.exp(Math.min(lw[p], cap));
    return Array.from({ length: this.n }, (_, i) => {
      let s = 0;
      for (let q = start[i]; q < start[i + 1]; q++) s += w[idx[q]];
      return s / (start[i + 1] - start[i]);
    });
  }
  get surviving() { let s = 0; for (let i = 0; i < this.n; i++) s += this.alive[i]; return s; }
  get failed() { return this.surviving === 0; }
  rankSets() {
    const { M } = this, sets = Array.from({ length: M }, () => new Set());
    for (let i = 0; i < this.n; i++) if (this.alive[i]) for (let j = 0; j < M; j++) sets[j].add(this.ranks[i * M + j]);
    return sets.map(s => [...s].sort((a, b) => a - b));
  }
}

export function hasCycle(D, M) {
  const C = closure(D, M);
  for (let j = 0; j < M; j++) if (C[j * M + j]) return true;
  return false;
}

// L_j = 1 + #certified better than j, U_j = M - #certified worse than j.
export function rankIntervals(D, M) {
  const L = new Int32Array(M).fill(1), U = new Int32Array(M).fill(M);
  for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) if (D[j * M + l]) { L[l]++; U[j]--; }
  return { L, U };
}

// tier(j) = 1 + length of the longest chain of certified dominators of j.
export function tiers(D, M) {
  let t = new Int32Array(M).fill(1);
  for (let r = 0; r <= M; r++) {
    const nt = new Int32Array(M).fill(1);
    for (let j = 0; j < M; j++) for (let l = 0; l < M; l++) if (D[j * M + l] && t[j] + 1 > nt[l]) nt[l] = t[j] + 1;
    let same = true;
    for (let j = 0; j < M; j++) if (nt[j] !== t[j]) { same = false; break; }
    if (same) return t;
    t = nt;
  }
  return null; // a cycle: an error has occurred
}

export function makeCertifier(method, M, alpha) {
  if (method === 'auto') method = M <= MAX_EXACT ? 'exact' : 'pooling';
  if (method === 'exact') return new Exact(M, alpha);
  if (method === 'pooling') return new Pooling(M, alpha);
  if (method === 'bonferroni') return new Bonferroni(M, alpha);
  throw new Error('unknown method ' + method);
}

// The whole method: observe items, report at any time, retire models.
export class RankCS {
  constructor(M, alpha = 0.05, { N = null, method = 'auto', bet = 'mixture', lam = 0.25 } = {}) {
    this.M = M; this.alpha = alpha;
    this.wealth = new Wealth(M, { N, bet, lam });
    this.cert = makeCertifier(method, M, alpha);
  }
  get t() { return this.wealth.t; }
  get active() { return this.wealth.active; }
  observe(x) { this.wealth.update(x); }
  retire(j) { this.wealth.retire(j); }
  report() {
    const M = this.M, lw = this.wealth.logWealth(), D = this.cert.update(lw);
    const failed = this.cert.failed, { L, U } = rankIntervals(D, M);
    return { t: this.t, D, L, U, tier: failed ? null : tiers(D, M), failed, lw,
             rankSets: this.cert instanceof Exact && !failed ? this.cert.rankSets() : null,
             surviving: this.cert instanceof Exact ? this.cert.surviving : null,
             active: Uint8Array.from(this.wealth.active), evaluations: this.wealth.evaluations };
  }
}

// +1 certified in the top k, -1 certified outside, 0 open.
export function topK(L, U, k) { return Array.from(L, (l, j) => (U[j] <= k ? 1 : l > k ? -1 : 0)); }

// Seeded random numbers and an item order.
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function permutation(n, seed) {
  const r = rng(seed), p = Int32Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const t = p[i]; p[i] = p[j]; p[j] = t; }
  return p;
}
