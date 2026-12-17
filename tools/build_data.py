"""Build the data files of the project page from data/processed and results/.

Run from the repository root:  python3 project_page/tools/build_data.py

Writes project_page/data/:
  manifest.json      example leaderboards: name, file, items, model names
  <id>.txt           per-item correctness, base64 of the packed bits: one row per item,
                     ceil(M/8) bytes, bit j = model j (little-endian bit order inside each byte)
  results.json       numbers shown in the results section, read from results/*.json

The examples are the per-item results of the Open LLM Leaderboard (January 2024 snapshot)
released by tinyBenchmarks (Maia Polo et al., ICML 2024). Only binary benchmarks are packed.
"""

from __future__ import annotations

import base64
import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data" / "processed"
RES = ROOT / "results"
OUT = ROOT / "project_page" / "data"

BENCH = {
    "mmlu": "MMLU",
    "hellaswag": "HellaSwag",
    "gsm8k": "GSM8K",
    "winogrande": "WinoGrande",
    "arc": "ARC-Challenge",
    "truthfulqa": "TruthfulQA",
}
PACKED = ("mmlu", "hellaswag", "gsm8k", "winogrande", "arc")


def load(name: str):
    z = np.load(DATA / f"{name}.npz")
    return z["scores"].astype(float), [str(m) for m in z["models"]]


def pack(x: np.ndarray) -> str:
    assert np.all((x == 0) | (x == 1))
    return base64.b64encode(np.packbits(x.astype(np.uint8), axis=1, bitorder="little").tobytes()).decode()


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    scores = {b: load(b) for b in BENCH}
    models = scores["mmlu"][1]
    for b in BENCH:
        assert scores[b][1] == models
    board = np.mean([scores[b][0].mean(axis=0) for b in BENCH], axis=0)
    top20 = np.argsort(-board, kind="stable")[:20]

    real = json.loads((RES / "real_leaderboard" / "real_leaderboard_orders50.json").read_text())
    assert [models[i] for i in top20] == real["subsets"]["top20"], "top-20 selection differs from the paper"

    manifest = []
    for b in PACKED:
        x, _ = scores[b]
        sub = x[:, top20]
        (OUT / f"{b}_top20.txt").write_text(pack(sub))
        manifest.append({"id": f"{b}_top20", "label": f"{BENCH[b]}: twenty top LLMs", "benchmark": BENCH[b],
                         "file": f"{b}_top20.txt", "items": int(sub.shape[0]),
                         "models": [models[i] for i in top20]})
    # the hero: twenty models spaced through the leaderboard (every 8th of the top 160), whose
    # ranking resolves gradually when the questions are treated as a sample from a larger pool
    ranked = np.argsort(-board, kind="stable")
    hero = []
    for k in range(0, 160, 8):  # skip models whose names are unsuitable for a headline figure
        i = k
        while any(w in models[ranked[i]].lower() for w in ("nsfw", "uncensored", "misaligned")):
            i += 1
        hero.append(ranked[i])
    hero = np.array(hero)
    x, _ = scores["mmlu"]
    (OUT / "mmlu_hero.txt").write_text(pack(x[:, hero]))
    manifest.insert(0, {"id": "mmlu_hero", "label": "MMLU: twenty LLMs spaced through the leaderboard", "benchmark": "MMLU",
                        "file": "mmlu_hero.txt", "items": int(x.shape[0]), "models": [models[i] for i in hero]})
    (OUT / "mmlu_all.txt").write_text(pack(x))
    manifest.append({"id": "mmlu_all", "label": "MMLU: all 395 LLMs", "benchmark": "MMLU",
                     "file": "mmlu_all.txt", "items": int(x.shape[0]), "models": models})
    (OUT / "manifest.json").write_text(json.dumps(manifest))

    # results shown on the page
    peek = json.loads((RES / "peeking" / "peeking_mixture_reps5000_n2000.json").read_text())
    peeking = {"looks": peek["looks"], "reps": peek["config"]["reps"], "scenarios": {}}
    for s, v in peek["scenarios"].items():
        peeking["scenarios"][s] = {
            "theta": v["theta"],
            "methods": {m: [{"p": r["ever_wrong"], "se": r["ever_wrong_se"]} for r in v["methods"][m]]
                        for m in ("holm_ztest", "holm_mcnemar", "ours_exact")},
        }
    full = json.loads((RES / "full_leaderboard" / "full_leaderboard_orders50.json").read_text())
    scale = []
    for b in ("mmlu", "hellaswag", "gsm8k", "winogrande", "arc", "truthfulqa"):
        t = real["results"][f"{b}/top20"]
        f = full["benchmarks"][b]
        scale.append({
            "benchmark": BENCH[b],
            "top20": {"half": t["ours"]["0.5"]["true_certified"] / t["true_pairs"],
                      "end": t["ours"]["1.0"]["true_certified"] / t["true_pairs"],
                      "tiers": t["ours"]["0.5"]["tiers"], "pairs": t["true_pairs"],
                      "wrong": t["ours"]["1.0"]["ever_wrong_so_far"]},
            "all": {"half": f["ours"]["0.5"]["true_certified"] / f["true_pairs"],
                    "end": f["ours"]["1.0"]["true_certified"] / f["true_pairs"],
                    "tiers": f["ours"]["0.5"]["tiers"], "pairs": f["true_pairs"], "wrong": f["ever_wrong"]},
        })
    cost = {"all395": full["benchmarks"]["mmlu"]["retire_topk"]["cost"],
            "top20": real["results"]["mmlu/top20"]["retire_topk"]["cost"]}
    (OUT / "results.json").write_text(json.dumps({"peeking": peeking, "scale": scale, "cost": cost}, indent=1))

    for row in scale:
        print(f"{row['benchmark']:13s} top20 half {100*row['top20']['half']:5.1f}% end {100*row['top20']['end']:5.1f}% "
              f"tiers {row['top20']['tiers']:.1f} | all half {100*row['all']['half']:5.1f}% end {100*row['all']['end']:5.1f}% "
              f"tiers {row['all']['tiers']:.1f}")
    print("cost", {k: round(100 * v, 1) for k, v in cost.items()})
    for p in sorted(OUT.iterdir()):
        print(f"{p.name:22s} {p.stat().st_size/1024:8.1f} KB")


if __name__ == "__main__":
    main()
