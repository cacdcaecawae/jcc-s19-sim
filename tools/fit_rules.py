#!/usr/bin/env python3
"""Deterministic heuristic-fit scorer for GPT-reviewed JCC training cases.

The scorer intentionally treats the JSON labels as observations. It does not
attempt pixel recognition or infer unreadable fields from the outcome.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import pathlib
import shutil
import subprocess
import sys
from collections import Counter, defaultdict
from statistics import mean
from typing import Any

SPLITS = ("train", "holdout", "post_match_review")
OUTCOMES = ("board", "opponent", "double_ko", "timeout")
TICK_MS = 250


def load_json(path: pathlib.Path) -> Any:
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)


def finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def validate_case(case: dict[str, Any], path: pathlib.Path) -> None:
    required = ("schema", "case_id", "match_id", "source_url", "video_timestamp_s", "patch", "patch_confidence", "split", "request", "actual")
    missing = [key for key in required if key not in case]
    if missing:
        raise ValueError(f"{path}: missing {missing}")
    if case["schema"] != "jcc-training-case/1":
        raise ValueError(f"{path}: unsupported schema {case['schema']!r}")
    if case["split"] not in SPLITS:
        raise ValueError(f"{path}: invalid split {case['split']!r}")
    if not isinstance(case["source_url"], str) or not case["source_url"].startswith(("http://", "https://")):
        raise ValueError(f"{path}: source_url must be public http(s) URL")
    if not finite_number(case["video_timestamp_s"]) or case["video_timestamp_s"] < 0:
        raise ValueError(f"{path}: invalid video_timestamp_s")
    request = case["request"]
    if not isinstance(request, dict) or not isinstance(request.get("board"), list) or not isinstance(request.get("opponent"), list):
        raise ValueError(f"{path}: request.board and request.opponent are required arrays")
    if not isinstance(case["actual"], dict) or case["actual"].get("outcome") not in OUTCOMES:
        raise ValueError(f"{path}: actual.outcome must be one of {OUTCOMES}")


def load_cases(root: pathlib.Path) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    manifest_path = root / "manifest.json"
    manifest = load_json(manifest_path)
    if manifest.get("schema") != "jcc-training-manifest/1":
        raise ValueError(f"{manifest_path}: unsupported manifest schema")
    cases: list[dict[str, Any]] = []
    for name in manifest.get("cases", []):
        path = root / name
        case = load_json(path)
        validate_case(case, path)
        case["_path"] = str(path)
        cases.append(case)
    # A case file omitted from the manifest is a data hygiene error. Pending
    # review files are intentionally excluded from scoring.
    listed = {pathlib.Path(name).name for name in manifest.get("cases", [])}
    actual = {path.name for path in root.glob("*.json") if path.name not in {"manifest.json", "pending_review.json"}}
    if listed != actual:
        raise ValueError(f"manifest case list mismatch: listed={sorted(listed)} actual={sorted(actual)}")
    by_match: dict[str, set[str]] = defaultdict(set)
    for case in cases:
        by_match[str(case["match_id"])].add(str(case["split"]))
    leaked = {match: sorted(splits) for match, splits in by_match.items() if len(splits) > 1}
    if leaked:
        raise ValueError(f"match_id split leakage: {leaked}")
    cases.sort(key=lambda c: (str(c["split"]), str(c["match_id"]), str(c["case_id"])))
    # Keep seed assignment stable when the caller selects one split.  The
    # evolution runner compares train-only and holdout-only reports, so those
    # reports must replay the same per-case seeds as the all-split baseline.
    for seed_index, case in enumerate(cases):
        case["_seed_index"] = seed_index
    return manifest, cases


def find_binary(explicit: str | None) -> pathlib.Path:
    candidates = []
    if explicit:
        candidates.append(pathlib.Path(explicit))
    candidates.extend([pathlib.Path("target/release/jcc-s19-sim"), pathlib.Path("target/debug/jcc-s19-sim")])
    found = next((path for path in candidates if path.exists() and os.access(path, os.X_OK)), None)
    if found is None:
        raise FileNotFoundError("jcc-s19-sim binary not found; run cargo build --locked --release first")
    return found


def load_genome(path: pathlib.Path | None) -> dict[str, Any] | None:
    if path is None:
        return None
    value = load_json(path)
    if isinstance(value, dict) and isinstance(value.get("genome"), dict):
        value = value["genome"]
    if not isinstance(value, dict):
        raise ValueError(f"{path}: rule genome must be a JSON object")
    allowed = {
        "opening_charge_permille", "opening_move_delay_ticks", "tie_break_mode",
        "cast_lock_extra_ticks", "damage_mana_permille", "flat_block_mode",
        "through_width_permille", "shield_timing_mode",
    }
    unknown = sorted(set(value) - allowed)
    if unknown:
        raise ValueError(f"{path}: unknown genome fields {unknown}")
    return load_genome_value(value)

def load_genome_value(value: dict[str, Any]) -> dict[str, Any]:
    allowed = {
        "opening_charge_permille", "opening_move_delay_ticks", "tie_break_mode",
        "cast_lock_extra_ticks", "damage_mana_permille", "flat_block_mode",
        "through_width_permille", "shield_timing_mode",
    }
    unknown = sorted(set(value) - allowed)
    if unknown:
        raise ValueError(f"unknown genome fields {unknown}")
    ranges = {
        "opening_charge_permille": (500, 1500), "opening_move_delay_ticks": (0, 8),
        "cast_lock_extra_ticks": (-4, 8), "damage_mana_permille": (500, 1500),
        "through_width_permille": (250, 3000),
    }
    for name, (low, high) in ranges.items():
        if name in value and (not isinstance(value[name], int) or not low <= value[name] <= high):
            raise ValueError(f"{name} must be an integer in [{low}, {high}]")
    enums = {
        "tie_break_mode": {"slot", "reverse_slot", "random_stream"},
        "flat_block_mode": {"per_packet", "first_cast_packet", "expanded"},
        "shield_timing_mode": {"immediate", "end_of_tick"},
    }
    for name, choices in enums.items():
        if name in value and value[name] not in choices:
            raise ValueError(f"{name} must be one of {sorted(choices)}")
    return value


def apply_genome(request: dict[str, Any], genome: dict[str, Any] | None) -> dict[str, Any]:
    payload = dict(request)
    if genome is not None:
        payload["rule_genome"] = dict(genome)
    return payload


def run_json(binary: pathlib.Path, command: str, payload: dict[str, Any], skip_check: bool = False) -> dict[str, Any]:
    if command == "check" and skip_check:
        return {}
    proc = subprocess.run(
        [str(binary), command, "-"],
        input=json.dumps(payload, ensure_ascii=False),
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"{binary.name} {command} failed ({proc.returncode}): {proc.stderr.strip()}")
    try:
        result = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"{binary.name} {command} returned invalid JSON: {proc.stdout[:500]!r}") from exc
    if not isinstance(result, dict):
        raise RuntimeError(f"{binary.name} {command} returned non-object JSON")
    return result


def outcome_probabilities(reports: list[dict[str, Any]]) -> dict[str, float]:
    counts = Counter(report.get("outcome") for report in reports)
    total = len(reports) or 1
    return {outcome: counts[outcome] / total for outcome in OUTCOMES}


def hex_distance(cell_a: int, cell_b: int) -> int:
    """Axial hex distance on the 7x8 row-major board (odd rows shifted right)."""
    r1, r2 = cell_a // 7, cell_b // 7
    dr = r2 - r1
    dq = (cell_b % 7) - (r2 // 2) - ((cell_a % 7) - (r1 // 2))
    return max(abs(dr), abs(dq), abs(dq + dr))


def slot_hp_percent(actor_state: dict[str, Any]) -> float | None:
    """Slot-width HP% matching the in-game health+shield bar."""
    if not finite_number(actor_state.get("max_hp")):
        return None
    maximum = float(actor_state["max_hp"])
    if maximum <= 0:
        return None
    hp = max(0.0, min(maximum, float(actor_state.get("hp", 0))))
    shield = max(0.0, float(actor_state.get("shield", 0)))
    return 100.0 * hp / max(maximum, hp + shield)


def extract_2d_observations(case: dict[str, Any], reports: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Read direct actual.health / actual.positions / actual.first_casts and,
    when an optional jcc-round-trace/1 is attached via actual.trace_2d or
    actual.trace_file, fill missing 2D observations strictly from clean
    (regular + observed + !uncertain) readings bound by (side, opening_at)."""
    actual = case["actual"]
    health = list(actual.get("health") or [])
    positions = list(actual.get("positions") or [])
    first_casts = list(actual.get("first_casts") or [])

    trace = actual.get("trace_2d")
    if trace is None and isinstance(actual.get("trace_file"), str):
        base = pathlib.Path(case["_path"]).parent if case.get("_path") else pathlib.Path(".")
        trace = load_json((base / actual["trace_file"]).resolve())
    if not isinstance(trace, dict) or trace.get("schema") != "jcc-round-trace/1" or not reports:
        return {"health": health, "positions": positions, "first_casts": first_casts}

    opening = reports[0].get("opening") or {}
    actors = list(opening.get("board") or []) + list(opening.get("opponent") or [])
    by_slot = {(a.get("side"), a.get("at")): a for a in actors}
    actor_by_instance: dict[int, int] = {}
    for item in trace.get("roster") or []:
        key = (item.get("side"), item.get("opening_at"))
        actor = by_slot.get(key)
        inst = item.get("instance")
        if actor is None or type(inst) is not int:
            continue
        if item.get("hero") is not None and item.get("hero") != actor.get("id"):
            raise ValueError(f"{case['case_id']}: trace_2d hero mismatch at {key}")
        if item.get("star") is not None and item.get("star") != actor.get("star"):
            raise ValueError(f"{case['case_id']}: trace_2d star mismatch at {key}")
        actor_by_instance[inst] = int(actor["actor"])

    frames0 = ((reports[0].get("replay") or {}).get("frames") or [{}])[0].get("actors") or []
    mana_caps = {i: float(st.get("mana_cap", 0)) for i, st in enumerate(frames0)}
    derived_health: list[dict[str, Any]] = []
    derived_positions: list[dict[str, Any]] = []
    mana_series: dict[int, list[tuple[int, float]]] = defaultdict(list)

    for frame in trace.get("frames") or []:
        if frame.get("kind", "regular") != "regular":
            continue
        at_ms = frame.get("at_ms")
        if type(at_ms) is not int or at_ms < 0:
            continue
        for unit in frame.get("units") or []:
            if unit.get("state") != "observed" or unit.get("uncertain"):
                continue
            actor = actor_by_instance.get(unit.get("instance"))
            if actor is None:
                continue
            hp = unit.get("hp_pct")
            if unit.get("hp_source") == "bar" and finite_number(hp) and 0 <= float(hp) <= 100:
                derived_health.append({"actor": actor, "at_ms": at_ms, "percent": float(hp)})
            cell = unit.get("cell")
            if type(cell) is int and 0 <= cell < 56:
                derived_positions.append({"actor": actor, "at_ms": at_ms, "cell": cell})
            mana = unit.get("mana_pct")
            if finite_number(mana) and 0 <= float(mana) <= 100 and mana_caps.get(actor, 0) > 0:
                mana_series[actor].append((at_ms, float(mana)))

    derived_casts: list[dict[str, Any]] = []
    for actor, series in sorted(mana_series.items()):
        series.sort(key=lambda pair: pair[0])
        for (t0, m0), (t1, m1) in zip(series, series[1:]):
            if 0 < t1 - t0 <= 1500 and m0 >= 60.0 and (m0 - m1) >= 45.0 and m1 <= 35.0:
                derived_casts.append({"actor": actor, "at_ms": (t0 + t1) / 2.0, "window_ms": [t0, t1]})
                break

    return {
        "health": health or derived_health,
        "positions": positions or derived_positions,
        "first_casts": first_casts or derived_casts,
    }


def nearest_actor_frame(replay: dict[str, Any], actor: int, at_ms: float) -> dict[str, Any] | None:
    frames = replay.get("frames") or []
    if not frames:
        return None
    target_tick = at_ms / TICK_MS
    frame = min(frames, key=lambda item: abs(float(item.get("tick", 0)) - target_tick))
    actors = frame.get("actors") or []
    return actors[actor] if 0 <= actor < len(actors) else None


def summarize_case(case: dict[str, Any], reports: list[dict[str, Any]]) -> dict[str, Any]:
    actual = case["actual"]
    outcome = actual["outcome"]
    probs = outcome_probabilities(reports)
    brier = sum((probs[key] - (1.0 if key == outcome else 0.0)) ** 2 for key in OUTCOMES)
    mode_count = max(Counter(report.get("outcome") for report in reports).values(), default=0)
    modes = sorted(key for key, count in Counter(report.get("outcome") for report in reports).items() if count == mode_count)
    predicted_mode = modes[0] if modes else None
    majority_decided = len(modes) == 1
    durations = [float(report["duration_ms"]) for report in reports if finite_number(report.get("duration_ms"))]
    duration_mae = abs(mean(durations) - float(actual["duration_ms"])) if durations and finite_number(actual.get("duration_ms")) else None

    damage_errors: list[float] = []
    for item in actual.get("units", []):
        if not finite_number(item.get("damage")):
            continue
        actor = int(item.get("actor", -1))
        observed = float(item["damage"])
        predicted = [float(report.get("scores", [])[actor].get("damage", 0)) for report in reports if actor >= 0 and actor < len(report.get("scores", []))]
        if predicted:
            damage_errors.append(abs(mean(predicted) - observed))
    damage_mae = mean(damage_errors) if damage_errors else None

    obs_2d = extract_2d_observations(case, reports)

    health_errors: list[float] = []
    for item in obs_2d["health"]:
        actor = int(item.get("actor", -1))
        observed = float(item["percent"])
        predicted: list[float] = []
        for report in reports:
            frame_actor = nearest_actor_frame(report.get("replay") or {}, actor, float(item.get("at_ms", 0)))
            pct = slot_hp_percent(frame_actor) if frame_actor else None
            if pct is not None:
                predicted.append(pct)
        if predicted:
            health_errors.append(abs(mean(predicted) - observed))
    health_mae = mean(health_errors) if health_errors else None

    position_dists: list[float] = []
    position_mismatches: list[float] = []
    for item in obs_2d["positions"]:
        actor = int(item.get("actor", -1))
        obs_cell = item.get("cell")
        if type(obs_cell) is not int or not 0 <= obs_cell < 56:
            continue
        dists: list[int] = []
        mismatches: list[float] = []
        for report in reports:
            frame_actor = nearest_actor_frame(report.get("replay") or {}, actor, float(item.get("at_ms", 0)))
            if frame_actor and type(frame_actor.get("cell")) is int and 0 <= frame_actor["cell"] < 56:
                d = hex_distance(frame_actor["cell"], obs_cell)
                dists.append(d)
                mismatches.append(1.0 if d > 0 else 0.0)
        if dists:
            position_dists.append(mean(dists))
            position_mismatches.append(mean(mismatches))
    position_hex_mae = mean(position_dists) if position_dists else None
    position_mismatch_rate = mean(position_mismatches) if position_mismatches else None

    cast_errors: list[float] = []
    for item in obs_2d["first_casts"]:
        actor = int(item.get("actor", -1))
        observed = float(item["at_ms"])
        seed_errs: list[float] = []
        for report in reports:
            scores = report.get("scores") or []
            if not (0 <= actor < len(scores)):
                continue
            pred_cast = scores[actor].get("first_cast_ms")
            if finite_number(pred_cast):
                seed_errs.append(abs(float(pred_cast) - observed))
            else:
                # Penalize missing expected cast instead of silently dropping it.
                fallback = max(float(report.get("duration_ms", 10_000.0)), observed + 5_000.0)
                seed_errs.append(abs(fallback - observed))
        if seed_errs:
            cast_errors.append(mean(seed_errs))
    first_cast_mae = mean(cast_errors) if cast_errors else None

    cast_count = mean(len((report.get("replay") or {}).get("casts") or []) for report in reports)
    hit_count = mean(len((report.get("replay") or {}).get("hits") or []) for report in reports)
    move_count = mean(len((report.get("replay") or {}).get("movements") or []) for report in reports)
    return {
        "case_id": case["case_id"], "match_id": case["match_id"], "split": case["split"],
        "actual_outcome": outcome, "outcome_probabilities": probs,
        "brier": round(brier, 8), "majority_prediction": predicted_mode,
        "majority_decided": majority_decided, "majority_correct": bool(majority_decided and predicted_mode == outcome),
        "duration_mae_ms": None if duration_mae is None else round(duration_mae, 4),
        "damage_mae": None if damage_mae is None else round(damage_mae, 4),
        "health_mae_pp": None if health_mae is None else round(health_mae, 4),
        "position_hex_mae": None if position_hex_mae is None else round(position_hex_mae, 4),
        "position_mismatch_rate": None if position_mismatch_rate is None else round(position_mismatch_rate, 4),
        "first_cast_mae_ms": None if first_cast_mae is None else round(first_cast_mae, 4),
        "predicted_duration_ms": None if not durations else round(mean(durations), 4),
        "event_summary": {"mean_casts": round(cast_count, 4), "mean_hits": round(hit_count, 4), "mean_movements": round(move_count, 4)},
        "actual_damage_total": round(sum(float(item.get("damage", 0)) for item in actual.get("units", []) if finite_number(item.get("damage"))), 4),
        "seed_count": len(reports),
    }


def composite_loss(row: dict[str, Any]) -> float:
    """Weighted loss with scale-free outcome, duration, damage, 2D health, 2D grid position, and cast terms."""
    terms: list[tuple[float, float]] = [(0.30, float(row["brier"]))]
    if row.get("duration_mae_ms") is not None:
        terms.append((0.15, float(row["duration_mae_ms"]) / 10_000.0))
    if row.get("damage_mae") is not None:
        terms.append((0.15, float(row["damage_mae"]) / max(float(row.get("actual_damage_total", 1.0)), 1.0)))
    if row.get("health_mae_pp") is not None:
        terms.append((0.20, float(row["health_mae_pp"]) / 100.0))
    if row.get("position_hex_mae") is not None:
        terms.append((0.12, min(1.0, float(row["position_hex_mae"]) / 6.0)))
    if row.get("first_cast_mae_ms") is not None:
        terms.append((0.08, min(1.0, float(row["first_cast_mae_ms"]) / 10_000.0)))
    weight = sum(weight for weight, _ in terms)
    return sum(weight * value for weight, value in terms) / weight if weight else 0.0


def mean_available(rows: list[dict[str, Any]], key: str) -> float | None:
    values = [float(row[key]) for row in rows if row.get(key) is not None]
    return None if not values else round(mean(values), 4)


def summarize_split(split: str, rows: list[dict[str, Any]]) -> dict[str, Any]:
    matches = sorted({str(row["match_id"]) for row in rows})
    decided = [row for row in rows if row["majority_decided"]]
    by_match: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        by_match[str(row["match_id"])].append(row)
    match_briers = [mean(float(row["brier"]) for row in match_rows) for match_rows in by_match.values() if match_rows]
    return {
        "split": split, "cases": len(rows), "matches": len(matches), "match_ids": matches,
        "brier_mean": mean_available(rows, "brier"),
        "brier_match_weighted": None if not match_briers else round(mean(match_briers), 4),
        "loss_mean": mean_available(rows, "loss"),
        "loss_match_weighted": None if not by_match else round(mean(mean(float(row["loss"]) for row in match_rows) for match_rows in by_match.values()), 8),
        "majority_accuracy": None if not decided else round(sum(row["majority_correct"] for row in decided) / len(decided), 4),
        "majority_decided": len(decided),
        "duration_mae_ms": mean_available(rows, "duration_mae_ms"),
        "damage_mae": mean_available(rows, "damage_mae"),
        "health_mae_pp": mean_available(rows, "health_mae_pp"),
        "position_hex_mae": mean_available(rows, "position_hex_mae"),
        "position_mismatch_rate": mean_available(rows, "position_mismatch_rate"),
        "first_cast_mae_ms": mean_available(rows, "first_cast_mae_ms"),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=pathlib.Path, default=pathlib.Path("data/training"))
    parser.add_argument("--binary")
    parser.add_argument("--genome", type=pathlib.Path, help="可选 RuleGenome JSON")
    parser.add_argument("--runs", type=int, default=64)
    parser.add_argument("--splits", nargs="+", choices=SPLITS, help="只评分指定分组，进化器用它隔离训练赛马与留出护栏")
    parser.add_argument("--seed-base", type=int, default=5000)
    parser.add_argument("--out", type=pathlib.Path)
    parser.add_argument("--skip-check", action="store_true")
    args = parser.parse_args()
    if args.runs <= 0:
        parser.error("--runs must be positive")
    manifest, cases = load_cases(args.root)
    if args.splits:
        cases = [case for case in cases if case["split"] in args.splits]
    genome = load_genome(args.genome)
    binary = find_binary(args.binary)
    genome_bytes = json.dumps(genome, ensure_ascii=False, sort_keys=True).encode() if genome is not None else b"default"
    rows: list[dict[str, Any]] = []
    for case in cases:
        request = apply_genome(case["request"], genome)
        request["profile"] = request.get("profile", "jcc-19.4")
        seed_index = int(case["_seed_index"])
        request["seed"] = args.seed_base + seed_index
        run_json(binary, "check", request, skip_check=args.skip_check)
        reports = []
        for offset in range(args.runs):
            payload = apply_genome(case["request"], genome)
            payload["seed"] = args.seed_base + seed_index * args.runs + offset
            payload["review"] = True
            reports.append(run_json(binary, "replay", payload, skip_check=True))
        row = summarize_case(case, reports)
        row["loss"] = round(composite_loss(row), 8)
        rows.append(row)
    summaries = [summarize_split(split, [row for row in rows if row["split"] == split]) for split in SPLITS]
    def error_score(row: dict[str, Any]) -> float:
        if row.get("loss") is not None:
            return float(row["loss"])
        vals = [row.get("brier"), row.get("duration_mae_ms"), row.get("damage_mae"), row.get("health_mae_pp"), row.get("first_cast_mae_ms")]
        present = [float(value) for value in vals if value is not None]
        return sum(present) / len(present) if present else float(row.get("brier", 0))
    top = sorted(rows, key=lambda row: (-error_score(row), row["case_id"]))[:5]
    result = {
        "schema": "jcc-fit-report/1", "training_schema": manifest.get("schema"),
        "binary": str(binary), "runs": args.runs, "seed_base": args.seed_base, "splits_requested": args.splits or list(SPLITS),
        "genome": genome, "genome_sha256": hashlib.sha256(genome_bytes).hexdigest(),
        "loss_formula": {
            "brier": 0.30,
            "duration_normalized": 0.15,
            "damage_normalized": 0.15,
            "health_normalized": 0.20,
            "position_hex_normalized": 0.12,
            "first_cast_normalized": 0.08,
        },
        "case_count": len(cases), "match_count": len({case["match_id"] for case in cases}),
        "splits": summaries, "cases": rows,
        "top_errors": [{**row, "error_score": round(error_score(row), 4)} for row in top],
        "notes": ["指标只使用结构化 actual 观察，unknown_notes 不会被补猜。", "历史补丁样本的 patch_confidence 会影响解释，不会被评分器静默修正。"],
    }
    encoded = json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(encoded, encoding="utf-8")
    sys.stdout.write(encoded)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
