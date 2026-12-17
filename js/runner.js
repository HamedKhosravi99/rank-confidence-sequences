// Replays an evaluation for the page and for its worker. No DOM here.
import * as R from './rcs.js';

export function columnMeans(x, N, M) {
  const m = new Float64Array(M);
  for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) m[j] += x[i * M + j];
  return m.map(v => v / N);
}

// Replays an evaluation: items in a given order, a report at every look, optional retirement.
export class Runner {
  constructor(x, N, M, o) {
    Object.assign(this, { x, N, M, o });
    this.seq = new R.RankCS(M, o.alpha, { N: o.finite ? N : null, method: o.method, bet: o.bet });
    this.perm = o.shuffle ? R.permutation(N, o.seed) : Int32Array.from({ length: N }, (_, i) => i);
    this.every = o.every >= 1 ? 1 : Math.max(1, Math.round(N * o.every));
    this.sum = new Float64Array(M); this.cnt = new Float64Array(M);
    this.stopped = new Int32Array(M).fill(-1);
    this.t = 0; this.looks = []; this.done = false;
    this.record(this.seq.report());
  }
  record(rep) {
    const { M } = this, mean = new Float32Array(M);
    for (let j = 0; j < M; j++) mean[j] = this.cnt[j] ? this.sum[j] / this.cnt[j] : NaN;
    let n = 0; for (const v of rep.D) n += v;
    this.looks.push({ t: rep.t, L: rep.L, U: rep.U, tier: rep.tier, mean, failed: rep.failed, nCert: n,
      evals: rep.evaluations, active: rep.active, stopped: Int32Array.from(this.stopped),
      D: M <= 400 ? rep.D : null, lw: M <= 100 ? Float32Array.from(rep.lw) : null });
    return rep;
  }
  step(budgetMs = 25) {
    const end = performance.now() + budgetMs, { x, M, seq } = this;
    while (!this.done && performance.now() < end) {
      if (this.t >= this.N) { this.done = true; break; }
      const row = this.perm[this.t] * M, act = seq.active;
      for (let j = 0; j < M; j++) if (act[j]) { this.sum[j] += x[row + j]; this.cnt[j]++; }
      seq.observe(x.subarray(row, row + M));
      this.t++;
      if (this.t % this.every === 0 || this.t === this.N) {
        const rep = this.record(seq.report());
        if (this.o.retireK) {
          const s = R.topK(rep.L, rep.U, this.o.retireK);
          s.forEach((v, j) => { if (v !== 0 && seq.active[j]) { seq.retire(j); this.stopped[j] = this.t; } });
          let a = 0; for (const v of seq.active) a += v;
          if (a <= 1 && this.t < this.N) { this.done = true; }
        }
        if (this.t === this.N) this.done = true;
      }
    }
    return this.done;
  }
}
