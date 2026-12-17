"""Reference reports from the Python package, for the JavaScript port to match.

Run from the repository root:  python3 project_page/tools/check_engine.py && node project_page/tools/check_engine.mjs
Writes project_page/tools/check_cases.json (not used by the page).
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "code"))
from rcs import RankConfidenceSequence  # noqa: E402

CASES = [
    # name, M, n, population, method, bet, every, retire_k, binary
    ("exact_finite", 5, 400, True, "exact", "mixture", 20, None, True),
    ("exact_stream", 6, 600, False, "exact", "mixture", 25, None, True),
    ("exact_fixed_bet_fractional", 4, 300, True, "exact", "fixed", 15, None, False),
    ("pooling_finite", 12, 1500, True, "shortcut", "mixture", 50, None, True),
    ("bonferroni_finite", 12, 1500, True, "bonferroni", "mixture", 50, None, True),
    ("pooling_retire_top3", 12, 1500, True, "shortcut", "mixture", 50, 3, True),
    ("exact_retire_top2", 6, 800, True, "exact", "mixture", 40, 2, True),
]


def main() -> None:
    out = []
    for i, (name, m, n, pop, method, bet, every, k, binary) in enumerate(CASES):
        rng = np.random.default_rng(100 + i)
        acc = np.sort(rng.uniform(0.35, 0.8, m))[::-1]
        acc[1] = acc[2]  # one exact tie in the abilities
        x = rng.random((n, m)) < acc
        x = x.astype(float) if binary else np.clip(acc + 0.25 * rng.standard_normal((n, m)), 0, 1)
        seq = RankConfidenceSequence(m, 0.05, population_size=n if pop else None, method=method, bet=bet)
        looks = []
        for t in range(n):
            if k is not None and seq.active.sum() <= 1:
                break
            seq.observe(np.where(seq.active, x[t], np.nan) if k is not None else x[t])
            if (t + 1) % every == 0 or t + 1 == n:
                rep = seq.report()
                lw = seq.wealth.log_wealth.copy()
                np.fill_diagonal(lw, 0.0)
                looks.append({"t": t + 1, "D": rep.dominance.astype(int).ravel().tolist(),
                              "lw": lw.ravel().tolist(), "failed": bool(rep.failed),
                              "active": seq.active.astype(int).tolist()})
                if k is not None:
                    known = (rep.upper <= k) | (rep.lower > k)
                    for j in np.flatnonzero(known & seq.active):
                        seq.retire(int(j))
        out.append({"name": name, "M": m, "n": n, "population": pop,
                    "method": {"shortcut": "pooling"}.get(method, method), "bet": bet, "every": every,
                    "retire_k": k, "x": x.ravel().tolist(), "looks": looks,
                    "evaluations": int(seq.evaluations)})
        print(f"{name:28s} looks={len(looks)} certified at end={sum(looks[-1]['D'])}")
    (Path(__file__).parent / "check_cases.json").write_text(json.dumps(out))


if __name__ == "__main__":
    main()
