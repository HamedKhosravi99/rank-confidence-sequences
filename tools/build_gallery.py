"""Gallery data: per-question scores of HELM Capabilities (Stanford CRFM), release v1.15.0.

Run from the repository root:  python3 project_page/tools/build_gallery.py

HELM publishes every run's per-instance statistics in a public bucket. For each of the five
scenarios (MMLU-Pro, GPQA, IFEval, WildBench, Omni-MATH) this script downloads the 68 models'
per_instance_stats.json, keeps HELM's main metric for each question, and writes one score matrix
(questions x models) per scenario. Questions that some model lacks are dropped. Each model's mean
is checked against the score HELM reports in its own leaderboard table.

Downloads are cached in data/raw/helm_capabilities_<release>/ (untracked).
Writes project_page/data/helm_<scenario>.txt (base64 of uint16 little-endian, score x 2520,
exact for fractions with denominators up to 10) and adds the entries to data/manifest.json.
"""

from __future__ import annotations

import base64
import json
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

RELEASE = "v1.15.0"
BUCKET = "https://storage.googleapis.com/crfm-helm-public/capabilities/benchmark_output"
ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "data" / "raw" / f"helm_capabilities_{RELEASE}"
OUT = ROOT / "project_page" / "data"
SCALE = 2520  # lcm(1..10)
NAMES = {"mmlu_pro": "MMLU-Pro", "gpqa": "GPQA", "ifeval": "IFEval", "wildbench": "WildBench", "omni_math": "Omni-MATH"}


def get(url: str, path: Path) -> bytes:
    if path.exists():
        return path.read_bytes()
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (research script)"})
    with urllib.request.urlopen(req, timeout=120) as r:
        data = r.read()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return data


def main() -> None:
    rel = f"{BUCKET}/releases/{RELEASE}"
    runs = json.loads(get(f"{rel}/runs_to_run_suites.json", CACHE / "runs_to_run_suites.json"))
    schema = json.loads(get(f"{rel}/schema.json", CACHE / "schema.json"))
    summary = json.loads(get(f"{rel}/summary.json", CACHE / "summary.json"))
    main_metric = {g["name"]: g["environment"]["main_name"] for g in schema["run_groups"] if g["name"] in NAMES}
    display = {m["name"]: m.get("display_name") or m["name"] for m in schema["models"]}
    org = {m["name"]: m.get("creator_organization") or "Other" for m in schema["models"]}

    def fetch(item):
        run, suite = item
        url = f"{BUCKET}/runs/{suite}/{urllib.parse.quote(run, safe='')}/per_instance_stats.json"
        return run, json.loads(get(url, CACHE / "runs" / (urllib.parse.quote(run, safe='') + ".json")))

    with ThreadPoolExecutor(16) as pool:
        stats = dict(pool.map(fetch, runs.items()))
    print(f"{len(stats)} runs from HELM Capabilities {RELEASE} ({summary.get('date')})")

    manifest = [m for m in json.loads((OUT / "manifest.json").read_text()) if not m["id"].startswith("helm_")]
    for scen, label in NAMES.items():
        metric = main_metric[scen]
        table = json.loads(get(f"{rel}/groups/{scen}.json", CACHE / f"group_{scen}.json"))[0]
        helm_score = {r[0]["value"]: r[1]["value"] for r in table["rows"]}
        per_model = {}
        for run, entries in stats.items():
            if run.split(":")[0] != scen:
                continue
            key = run.split("model=")[1].split(",")[0]
            model = key.replace("_", "/", 1)
            scores = {}
            for e in entries:
                if e.get("train_trial_index", 0) != 0:
                    continue
                for s in e["stats"]:
                    n = s["name"]
                    if n["name"] == metric and n.get("split") == "test" and not n.get("perturbation"):
                        scores[e["instance_id"]] = s["mean"]
            per_model[model] = scores
        models = sorted(per_model, key=lambda m: display.get(m, m).lower())
        common = sorted(set.intersection(*(set(per_model[m]) for m in models)), key=lambda i: (len(i), i))
        x = np.array([[per_model[m][i] for m in models] for i in common], dtype=float)
        assert x.min() >= 0 and x.max() <= 1, (scen, x.min(), x.max())
        q = np.round(x * SCALE)
        err = np.abs(q / SCALE - x).max()
        names = [display.get(m, m) for m in models]
        diffs = [abs(np.mean([per_model[m][i] for i in per_model[m]]) - helm_score[n]) for m, n in zip(models, names) if n in helm_score]
        print(f"{label:10s} metric={metric:30s} models={len(models)} questions={len(common)} "
              f"(dropped {max(len(v) for v in per_model.values()) - len(common)}) quantization error={err:.1e} "
              f"max |mean - HELM table| = {max(diffs):.1e} over {len(diffs)} models")
        assert err < 2e-3
        (OUT / f"helm_{scen}.txt").write_text(base64.b64encode(q.astype("<u2").tobytes()).decode())
        manifest.append({"id": f"helm_{scen}", "label": f"{label}: {len(models)} LLMs on HELM", "benchmark": label,
                         "file": f"helm_{scen}.txt", "encoding": "u16", "scale": SCALE, "items": len(common),
                         "models": names, "orgs": [org.get(m, "Other") for m in models],
                         "source": f"HELM Capabilities {RELEASE}, {summary.get('date')}",
                         "metric": metric, "gallery": True})
    (OUT / "manifest.json").write_text(json.dumps(manifest))


if __name__ == "__main__":
    main()
