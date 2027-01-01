#!/usr/bin/env python3
"""Score frozen discovery packs without modifying the engine.

Each pack directory contains request.json, labels.json and trace.json. Missing
packs are reported explicitly as insufficient_data. Replays are run once per
pack through diagnose_calibration.diagnose_trace so outcome, duration, damage,
health MAE, and 2D first-divergence metrics are all computed from the exact
same fixed-seed runs. Metrics are reported both per-round and grouped by
match_id so multi-round clips cannot inflate sample counts.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import statistics
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))

import diagnose_calibration as diag  # noqa: E402

OUTCOMES = ("board", "opponent", "double_ko", "timeout")


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def compute_damage_mae(scenario: dict, labels: dict) -> float | None:
    by_actor = scenario.get("mean_damage_by_actor") or {}
    units = labels.get("units")
    if isinstance(units, list):
        errs = []
        for entry in units:
            if not isinstance(entry, dict):
                continue
            actor, actual = entry.get("actor"), entry.get("damage")
            if isinstance(actor, int) and isinstance(actual, (int, float)) and actor in by_actor:
                errs.append(abs(by_actor[actor] - actual))
        if errs:
            return statistics.mean(errs)
    ranked = labels.get("damage")
    if isinstance(ranked, list):
        actual_vals = [v for v in ranked if isinstance(v, (int, float))]
        if actual_vals:
            board_actors = [
                a["actor"]
                for a in scenario.get("opening_actors", [])
                if a.get("side") == "board" and a["actor"] in by_actor
            ]
            pred_vals = sorted((by_actor[a] for a in board_actors), reverse=True)
            actual_sorted = sorted(actual_vals, reverse=True)
            n = min(len(pred_vals), len(actual_sorted))
            if n > 0:
                return statistics.mean(abs(pred_vals[i] - actual_sorted[i]) for i in range(n))
    return None


def evaluate_case(
    binary: Path,
    request: dict,
    labels: dict,
    trace: dict,
    runs: int,
    timing_ms: int = 333,
    tolerance_pp: float = 5.0,
    max_gap_ms: int = 2000,
) -> dict:
    actual = labels.get("outcome")
    if actual not in OUTCOMES:
        raise ValueError("labels.outcome must be one of " + ",".join(OUTCOMES))
    scenario = diag.diagnose_trace(
        binary, request, trace, runs, timing_ms, tolerance_pp, max_gap_ms
    )
    counts = {k: int(scenario["outcomes"].get(k, 0)) for k in OUTCOMES}
    probs = {k: counts[k] / runs for k in OUTCOMES}
    majority = max(OUTCOMES, key=lambda k: counts[k])
    tied = sum(v == counts[majority] for v in counts.values()) > 1
    duration_actual = labels.get("duration_ms")
    duration_mean = scenario.get("duration_mean_ms")
    duration_mae = (
        abs(duration_mean - duration_actual)
        if isinstance(duration_actual, (int, float)) and isinstance(duration_mean, (int, float))
        else None
    )
    earliest = scenario.get("earliest_divergence")
    return {
        "outcome": actual,
        "brier": sum((probs[k] - (1.0 if k == actual else 0.0)) ** 2 for k in OUTCOMES),
        "majority": None if tied else majority,
        "majority_correct": None if tied else majority == actual,
        "duration_mae_ms": duration_mae,
        "damage_mae": compute_damage_mae(scenario, labels),
        "health_mae_pp": scenario.get("health_mae_pp"),
        "first_divergence_ms": scenario.get("first_divergence_ms"),
        "first_divergence_dimension": earliest["dimension"] if earliest else None,
        "has_hp_divergence": scenario.get("first_persistent") is not None,
        "has_position_divergence": scenario.get("first_position_divergence") is not None,
        "has_cast_divergence": scenario.get("first_cast_divergence") is not None,
        "runs": runs,
        "predicted_probs": probs,
        "request_sha256": scenario["request_sha256"],
    }


def match_weighted_mean(rows: list[dict], key: str) -> float | None:
    grouped = defaultdict(list)
    for row in rows:
        val = row.get(key)
        if isinstance(val, (int, float)):
            grouped[row["match_id"]].append(val)
    if not grouped:
        return None
    return statistics.mean(statistics.mean(vals) for vals in grouped.values())


def summarize(rows: list[dict]) -> dict:
    if not rows:
        return {
            "n_cases": 0,
            "n_matches": 0,
            "status": "insufficient_data",
            "reason": "没有同时存在 request.json、labels.json 和有效 trace.json 的同补丁开局",
        }
    vals = lambda k: [r[k] for r in rows if isinstance(r.get(k), (int, float))]
    decided = [r for r in rows if r.get("majority") is not None]
    diverged = [r for r in rows if isinstance(r.get("first_divergence_ms"), (int, float))]
    by_dim = {
        dim: sum(r.get("first_divergence_dimension") == dim for r in rows)
        for dim in ("hp", "position", "cast")
    }
    return {
        "n_cases": len(rows),
        "n_matches": len({r["match_id"] for r in rows}),
        "status": "ok",
        "mean_brier": statistics.mean(vals("brier")) if vals("brier") else None,
        "match_weighted_brier": match_weighted_mean(rows, "brier"),
        "majority_accuracy": (
            sum(bool(r["majority_correct"]) for r in decided) / len(decided) if decided else None
        ),
        "majority_decided": len(decided),
        "duration_mae_ms": statistics.mean(vals("duration_mae_ms")) if vals("duration_mae_ms") else None,
        "damage_mae": statistics.mean(vals("damage_mae")) if vals("damage_mae") else None,
        "health_mae_pp": statistics.mean(vals("health_mae_pp")) if vals("health_mae_pp") else None,
        "match_weighted_health_mae_pp": match_weighted_mean(rows, "health_mae_pp"),
        "first_divergence_rate": len(diverged) / len(rows),
        "median_first_divergence_ms": (
            statistics.median(r["first_divergence_ms"] for r in diverged) if diverged else None
        ),
        "hp_divergence_rate": sum(bool(r["has_hp_divergence"]) for r in rows) / len(rows),
        "position_divergence_rate": sum(bool(r["has_position_divergence"]) for r in rows) / len(rows),
        "cast_divergence_rate": sum(bool(r["has_cast_divergence"]) for r in rows) / len(rows),
        "earliest_by_dimension": by_dim,
    }


def evaluate_root(
    root: Path,
    binary: Path,
    runs: int = 64,
    timing_ms: int = 333,
    tolerance_pp: float = 5.0,
    max_gap_ms: int = 2000,
) -> dict:
    splits_path = root / "splits.json"
    split = (
        json.loads(splits_path.read_text())
        if splits_path.exists()
        else {"discovery_debug": [], "discovery_holdout": []}
    )
    debug_ids = set(split.get("discovery_debug", []))
    holdout_ids = set(split.get("discovery_holdout", []))
    overlap = sorted(debug_ids & holdout_ids)
    if overlap:
        raise ValueError(f"splits.json 存在跨分组重复对局: {overlap}")

    result = {
        "schema": "jcc-discovery-eval/1",
        "binary": str(binary),
        "binary_sha256": digest(binary) if binary.exists() else None,
        "runs": runs,
        "timing_ms": timing_ms,
        "tolerance_pp": tolerance_pp,
        "max_gap_ms": max_gap_ms,
        "splits_sha256": digest(splits_path) if splits_path.exists() else None,
        "sets": {},
    }
    for set_name, ids in (("discovery_debug", debug_ids), ("discovery_holdout", holdout_ids)):
        rows, missing = [], []
        for request_path in sorted(root.rglob("request.json")):
            pack = request_path.parent
            match_id = pack.parent.name
            if match_id not in ids:
                continue
            label_path, trace_path = pack / "labels.json", pack / "trace.json"
            if not label_path.exists() or not trace_path.exists():
                missing.append(str(pack))
                continue
            if not binary.exists():
                missing.append(str(pack) + ":binary")
                continue
            try:
                req_doc = json.loads(request_path.read_text())
                request = req_doc.get("request", req_doc)
                labels = json.loads(label_path.read_text())
                trace = json.loads(trace_path.read_text())
                row = evaluate_case(
                    binary, request, labels, trace, runs, timing_ms, tolerance_pp, max_gap_ms
                )
                row["match_id"] = match_id
                row["stage"] = pack.name
                rows.append(row)
            except Exception as exc:
                missing.append(f"{pack}: {exc}")
        result["sets"][set_name] = {**summarize(rows), "missing": missing, "rows": rows}
    result["frozen_prediction_sha256"] = hashlib.sha256(
        json.dumps(result["sets"], sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()
    return result


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--root", type=Path, default=ROOT / "out/discovery")
    ap.add_argument("--binary", type=Path, default=ROOT / "target/release/jcc-s19-sim")
    ap.add_argument("--runs", type=int, default=64)
    ap.add_argument("--timing-ms", type=int, default=333)
    ap.add_argument("--tolerance-pp", type=float, default=5.0)
    ap.add_argument("--max-gap-ms", type=int, default=2000)
    ap.add_argument("--strict", action="store_true", help="exit non-zero if any pack fails or is missing")
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()
    result = evaluate_root(
        args.root, args.binary.resolve(), args.runs, args.timing_ms, args.tolerance_pp, args.max_gap_ms
    )
    text = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text)
    print(text, end="")
    if args.strict and any(s["missing"] for s in result["sets"].values()):
        sys.exit(1)


if __name__ == "__main__":
    main()
