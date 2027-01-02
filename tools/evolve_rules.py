#!/usr/bin/env python3
"""Deterministic multi-generation RuleGenome race with a holdout guardrail.

Tracks visited genomes across all generations so the race never wastes rounds
re-evaluating identical candidates. Generation 1 prioritizes explicit heuristic
candidates and round-robin single-gene coverage across every gene; subsequent
generations exhaust remaining single-gene neighbors and then explore multi-gene
combinations and larger deterministic steps from the current elite pool.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import math
import pathlib
import random
import subprocess
import sys
from typing import Any

import fit_rules

ROOT = pathlib.Path(__file__).resolve().parents[1]
SPACE_PATH = ROOT / "data" / "rule-space.json"
NUMERIC = {
    "opening_charge_permille",
    "opening_move_delay_ticks",
    "cast_lock_extra_ticks",
    "damage_mana_permille",
    "through_width_permille",
}
STEPS = {
    "opening_charge_permille": 25,
    "opening_move_delay_ticks": 1,
    "cast_lock_extra_ticks": 1,
    "damage_mana_permille": 25,
    "through_width_permille": 50,
}
RANGES = {
    "opening_charge_permille": (500, 1500),
    "opening_move_delay_ticks": (0, 8),
    "cast_lock_extra_ticks": (-4, 8),
    "damage_mana_permille": (500, 1500),
    "through_width_permille": (250, 3000),
}
ENUMS = {
    "tie_break_mode": ["slot", "reverse_slot", "random_stream"],
    "flat_block_mode": ["per_packet", "first_cast_packet", "expanded"],
    "shield_timing_mode": ["immediate", "end_of_tick"],
}
ALL_GENES = sorted(NUMERIC | set(ENUMS))


def canonical(genome: dict[str, Any]) -> str:
    return json.dumps(genome, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(genome: dict[str, Any]) -> str:
    return hashlib.sha256(canonical(genome).encode()).hexdigest()


def default_genome() -> dict[str, Any]:
    return dict(json.loads(SPACE_PATH.read_text(encoding="utf-8"))["default_genome"])


def normalize_genome(value: dict[str, Any]) -> dict[str, Any]:
    result = default_genome()
    result.update(value)
    fit_rules.load_genome_value(result)
    return result


def single_gene_neighbors(genome: dict[str, Any], multiplier: int = 1) -> list[dict[str, Any]]:
    """Return single-gene neighbors ordered round-robin across all genes so
    small populations cover every gene instead of saturating alphabetically."""
    buckets: list[list[dict[str, Any]]] = []
    for name in ALL_GENES:
        group: list[dict[str, Any]] = []
        if name in NUMERIC:
            step = STEPS[name] * multiplier
            low, high = RANGES[name]
            for delta in (step, -step):
                value = int(genome[name]) + delta
                if low <= value <= high and value != int(genome[name]):
                    candidate = dict(genome)
                    candidate[name] = value
                    group.append(candidate)
        else:
            current = genome[name]
            for value in ENUMS[name]:
                if value != current:
                    candidate = dict(genome)
                    candidate[name] = value
                    group.append(candidate)
        if group:
            buckets.append(group)
    ordered: list[dict[str, Any]] = []
    depth = max((len(b) for b in buckets), default=0)
    for idx in range(depth):
        for bucket in buckets:
            if idx < len(bucket):
                ordered.append(bucket[idx])
    seen: set[str] = set()
    unique: list[dict[str, Any]] = []
    for candidate in ordered:
        key = canonical(candidate)
        if key not in seen:
            seen.add(key)
            unique.append(candidate)
    return unique


def neighbors(genome: dict[str, Any]) -> list[dict[str, Any]]:
    return single_gene_neighbors(genome, multiplier=1)


def mutate_random(base: dict[str, Any], rng: random.Random, k_genes: int) -> dict[str, Any]:
    candidate = dict(base)
    chosen = rng.sample(ALL_GENES, k=min(k_genes, len(ALL_GENES)))
    for name in chosen:
        if name in NUMERIC:
            low, high = RANGES[name]
            step = STEPS[name]
            # Pick a deterministic multi-step jump within valid bounds.
            delta_steps = rng.choice([-4, -2, -1, 1, 2, 4])
            value = max(low, min(high, int(candidate[name]) + delta_steps * step))
            if value == int(candidate[name]):
                value = min(high, int(candidate[name]) + step) if int(candidate[name]) + step <= high else max(low, int(candidate[name]) - step)
            candidate[name] = value
        else:
            options = [v for v in ENUMS[name] if v != candidate[name]]
            if options:
                candidate[name] = rng.choice(options)
    return candidate


def select_population(
    current: dict[str, Any],
    elites: list[dict[str, Any]],
    manual: list[dict[str, Any]],
    visited: set[str],
    size: int,
    seed: int,
) -> list[dict[str, Any]]:
    """Build up to `size` unvisited candidates:
    1. Explicit manual/heuristic candidates first;
    2. Unvisited 1-step single-gene neighbors (round-robin across all 8 genes);
    3. Unvisited 2-step & 4-step single-gene jumps;
    4. Deterministic 2-gene & 3-gene combinations around current & elite parents."""
    chosen: list[dict[str, Any]] = []
    local_seen: set[str] = set()

    def try_add(genome: dict[str, Any]) -> bool:
        key = canonical(genome)
        if key in visited or key in local_seen:
            return False
        local_seen.add(key)
        chosen.append(genome)
        return len(chosen) >= size

    for candidate in manual:
        if try_add(candidate):
            return chosen
    for mult in (1, 2, 4):
        for candidate in single_gene_neighbors(current, multiplier=mult):
            if try_add(candidate):
                return chosen
    rng = random.Random(seed)
    parents = [current] + [g for g in elites if canonical(g) != canonical(current)]
    for attempt in range(size * 24):
        parent = parents[attempt % len(parents)]
        k = 2 if attempt % 3 != 2 else 3
        if try_add(mutate_random(parent, rng, k)):
            return chosen
    return chosen


def changed_genes(a: dict[str, Any], b: dict[str, Any]) -> list[str]:
    return [name for name in ALL_GENES if a.get(name) != b.get(name)]


def train_holdout(
    report: dict[str, Any], required_splits: list[str] | None = None,
) -> tuple[float | None, float | None]:
    rows = {row["split"]: row for row in report.get("splits", [])}
    required = set(required_splits or ["train", "holdout"])

    def value(name: str) -> float | None:
        if name not in required:
            return None
        row = rows.get(name, {})
        if not row.get("cases") or not row.get("matches"):
            raise ValueError(f"{name} report has no scored independent match")
        raw = row.get("loss_match_weighted")
        if not fit_rules.finite_number(raw):
            raise ValueError(f"{name} report requires finite loss_match_weighted")
        return float(raw)

    return value("train"), value("holdout")


def accept_candidate(
    train_loss: float,
    holdout_loss: float,
    best_train: float,
    best_holdout: float,
    epsilon: float = 1e-9,
) -> tuple[bool, str]:
    if not all(math.isfinite(loss) for loss in (train_loss, holdout_loss, best_train, best_holdout)):
        return False, "nonfinite_loss"
    if train_loss >= best_train - epsilon:
        return False, "train_loss_not_lower"
    if holdout_loss > best_holdout + epsilon:
        return False, "holdout_loss_regressed"
    return True, "promoted"


def holdout_limit(population_size: int, requested: int | None) -> int:
    """Return how many candidates receive a holdout run.

    The safe default checks every candidate. A smaller explicit limit remains
    available for deliberately cheap exploratory runs and is recorded as such.
    """
    if population_size < 0:
        raise ValueError("population_size must be non-negative")
    if requested is None:
        return population_size
    if requested < 1:
        raise ValueError("holdout-top must be positive when supplied")
    return min(population_size, requested)


def evaluation_protocol(population_size: int, requested: int | None) -> dict[str, Any]:
    checked = holdout_limit(population_size, requested)
    return {
        "loss_metric": "loss_match_weighted",
        "holdout_policy": "all_candidates" if requested is None else "top_train",
        "holdout_top": requested,
        "candidate_count": population_size,
        "holdout_checked_count": checked,
        "holdout_coverage": (checked / population_size) if population_size else 1.0,
    }


def run_fit(
    genome: dict[str, Any],
    args: argparse.Namespace,
    generation: int,
    index: int,
    splits: list[str] | None = None,
) -> dict[str, Any]:
    args.out_dir.mkdir(parents=True, exist_ok=True)
    tag = f"g{generation:02d}-{index:03d}-{digest(genome)[:12]}"
    genome_path = args.out_dir / f"{tag}.genome.json"
    report_path = args.out_dir / f"{tag}.report.json"
    genome_path.write_text(json.dumps(genome, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    command = [
        sys.executable,
        str(ROOT / "tools" / "fit_rules.py"),
        "--root",
        str(args.root),
        "--binary",
        str(args.binary),
        "--genome",
        str(genome_path),
        "--runs",
        str(args.runs),
        "--seed-base",
        str(args.seed_base),
        "--out",
        str(report_path),
    ]
    if splits:
        command.extend(["--splits", *splits])
    proc = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"fit failed for {tag}: {proc.stderr[-1000:]}")
    report = json.loads(report_path.read_text(encoding="utf-8"))
    train_loss, holdout_loss = train_holdout(report, splits)
    return {
        "genome": genome,
        "genome_sha256": digest(genome),
        "report_path": str(report_path),
        "train_loss": train_loss,
        "holdout_loss": holdout_loss,
        "splits": report.get("splits", []),
        "top_errors": report.get("top_errors", []),
    }


def score_population(population: list[dict[str, Any]], args: argparse.Namespace, generation: int) -> list[dict[str, Any]]:
    jobs = [(idx, genome) for idx, genome in enumerate(population)]
    rows: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futures = {pool.submit(run_fit, genome, args, generation, idx, ["train"]): idx for idx, genome in jobs}
        for future in concurrent.futures.as_completed(futures):
            rows.append(future.result())
    return sorted(rows, key=lambda row: (row["train_loss"], row["genome_sha256"]))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=pathlib.Path, default=ROOT / "data" / "training")
    parser.add_argument("--binary", type=pathlib.Path, default=ROOT / "target" / "release" / "jcc-s19-sim")
    parser.add_argument("--out-dir", type=pathlib.Path, default=ROOT / "out" / "evolution")
    parser.add_argument("--evolved-out", type=pathlib.Path, default=ROOT / "data" / "evolved-rule-genome.json")
    parser.add_argument("--generations", type=int, default=4)
    parser.add_argument("--population", type=int, default=8)
    parser.add_argument(
        "--holdout-top",
        type=int,
        default=None,
        help="最多对训练集前 N 名做留出检查；默认检查本代全部候选",
    )
    parser.add_argument("--runs", type=int, default=8)
    parser.add_argument("--seed-base", type=int, default=5000)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--candidate", action="append", type=pathlib.Path, default=[])
    args = parser.parse_args()
    if args.generations < 1 or args.population < 1 or args.runs < 1:
        parser.error("generations, population and runs must be positive")
    if args.holdout_top is not None and args.holdout_top < 1:
        parser.error("holdout-top must be positive when supplied")
    if not args.binary.exists():
        parser.error(f"binary not found: {args.binary}")
    _, cases = fit_rules.load_cases(args.root)
    case_count = len(cases)
    match_count = len({str(case["match_id"]) for case in cases})
    split_counts = {
        split: {
            "cases": sum(case["split"] == split for case in cases),
            "matches": len({str(case["match_id"]) for case in cases if case["split"] == split}),
        }
        for split in fit_rules.SPLITS
    }
    for split in ("train", "holdout"):
        if not split_counts[split]["matches"]:
            parser.error(f"{split} requires at least one independent match")
    args.out_dir.mkdir(parents=True, exist_ok=True)

    # Always anchor generation 0 at the default R_0.
    r_best = default_genome()
    baseline_row = run_fit(r_best, args, 0, 0)
    best_train, best_holdout = baseline_row["train_loss"], baseline_row["holdout_loss"]
    visited: set[str] = {canonical(r_best)}
    genes_explored: set[str] = set()
    elites: list[dict[str, Any]] = [r_best]

    history: dict[str, Any] = {
        "schema": "jcc-evolution-history/1",
        "rule_space": str(SPACE_PATH),
        "root": str(args.root),
        "runs": args.runs,
        "seed_base": args.seed_base,
        "evaluation_protocol": {
            **evaluation_protocol(0, args.holdout_top),
            "holdout_case_count": split_counts["holdout"]["cases"],
            "holdout_match_count": split_counts["holdout"]["matches"],
            "holdout_role": "development_validation",
        },
        "generations": [],
        "baseline": baseline_row,
    }
    current = r_best
    manual: list[dict[str, Any]] = []
    for path in args.candidate:
        value = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(value, dict) and isinstance(value.get("genome"), dict):
            value = value["genome"]
        manual.append(normalize_genome(value))

    for generation in range(1, args.generations + 1):
        population = select_population(
            current=current,
            elites=elites,
            manual=manual,
            visited=visited,
            size=args.population,
            seed=args.seed_base * 31 + generation,
        )
        if not population:
            break
        for genome in population:
            visited.add(canonical(genome))
            genes_explored.update(changed_genes(default_genome(), genome))
        rows = score_population(population, args, generation)
        # Keep top train performers in the elite pool for crossover/multi-gene search.
        for candidate_row in rows[:2]:
            if all(canonical(candidate_row["genome"]) != canonical(e) for e in elites):
                elites.append(candidate_row["genome"])
        elites = elites[-6:]

        for row in rows:
            row["holdout_checked"] = False
            row["status"] = "not_holdout_checked"
        limit = holdout_limit(len(rows), args.holdout_top)
        for position, row in enumerate(rows[:limit]):
            holdout = run_fit(row["genome"], args, generation, 1000 + position, ["holdout"])
            row["holdout_checked"] = True
            row["holdout_loss"] = holdout["holdout_loss"]
            row["holdout_splits"] = holdout["splits"]
            row["holdout_report_path"] = holdout["report_path"]
            if row["train_loss"] >= best_train - 1e-9:
                row["status"] = "train_loss_not_lower"
                continue
            accepted, reason = accept_candidate(row["train_loss"], row["holdout_loss"], best_train, best_holdout)
            row["status"] = reason
            if accepted:
                best_train, best_holdout = row["train_loss"], row["holdout_loss"]
                current = row["genome"]
                r_best = current
        protocol = evaluation_protocol(len(rows), args.holdout_top)
        protocol["holdout_checked_count"] = sum(row["holdout_checked"] for row in rows)
        protocol["holdout_coverage"] = protocol["holdout_checked_count"] / len(rows)
        protocol["holdout_case_count"] = split_counts["holdout"]["cases"]
        protocol["holdout_match_count"] = split_counts["holdout"]["matches"]
        history["generations"].append({
            "generation": generation,
            "r_best": r_best,
            "r_best_sha256": digest(r_best),
            "train_loss": best_train,
            "holdout_loss": best_holdout,
            **protocol,
            "candidates": rows,
        })

    final_report = run_fit(r_best, args, args.generations + 1, 0)
    protocol = history["evaluation_protocol"]
    protocol["candidate_count"] = sum(row["candidate_count"] for row in history["generations"])
    protocol["holdout_checked_count"] = sum(row["holdout_checked_count"] for row in history["generations"])
    protocol["holdout_coverage"] = (
        protocol["holdout_checked_count"] / protocol["candidate_count"]
        if protocol["candidate_count"] else None
    )
    result = {
        "schema": "jcc-evolved-rule-genome/1",
        "genome": r_best,
        "genome_sha256": digest(r_best),
        "source": {
            "training_root": str(args.root.relative_to(ROOT)) if args.root.is_relative_to(ROOT) else str(args.root),
            "case_count": case_count,
            "match_count": match_count,
            "patch": "case labels only; see training manifest",
            "split_counts": split_counts,
        },
        "baseline": {
            "genome": default_genome(),
            "train_loss": baseline_row["train_loss"],
            "holdout_loss": baseline_row["holdout_loss"],
        },
        "final": {
            "train_loss": final_report["train_loss"],
            "holdout_loss": final_report["holdout_loss"],
            "report_path": final_report["report_path"],
        },
        "evolution": {
            "generations": len(history["generations"]),
            "runs_per_case": args.runs,
            "unique_candidates_evaluated": len(visited) - 1,
            "genes_explored": sorted(genes_explored),
            "history_path": str(args.out_dir / "history.json"),
        },
        "evaluation_protocol": history["evaluation_protocol"],
        "status": "experimental_candidate",
        "default_jcc_profile_unchanged": True,
    }
    args.evolved_out.parent.mkdir(parents=True, exist_ok=True)
    args.evolved_out.write_text(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    history["final"] = result
    (args.out_dir / "history.json").write_text(json.dumps(history, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
