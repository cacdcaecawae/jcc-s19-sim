#!/usr/bin/env python3
"""Localize a persistent replay-vs-observation gap without tuning the engine."""
import argparse
from collections import Counter, defaultdict
from copy import deepcopy
import hashlib
import json
import math
from pathlib import Path
import statistics
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                     separators=(",", ":")).encode()).hexdigest()


def window(at_ms, step, timing_ms):
    """Include nearest frame plus all ticks in the declared timing envelope."""
    nearest = (at_ms + step // 2) // step
    low = max(0, (at_ms - timing_ms + step - 1) // step)
    high = max(0, (at_ms + timing_ms) // step)
    return min(low, nearest), nearest, max(high, nearest)


def hp_percent(state):
    maximum = state["max_hp"]
    if maximum <= 0:
        raise ValueError("opening actor has no valid max_hp")
    return 100 * max(0, min(maximum, state["hp"])) / maximum


def classify(point, tolerance_pp):
    """Outside the entire tested envelope; do not call early terminal holds
    a mechanism divergence. Thresholds are sensitivity assumptions."""
    if point["ended_in_window"]:
        return "terminal_overlap"
    observed = point["observed_pct"]
    if observed + tolerance_pp < point["envelope_min"]:
        return "engine_hp_high"
    if observed - tolerance_pp > point["envelope_max"]:
        return "engine_hp_low"
    return "within_envelope"


def persistent(points, max_gap_ms):
    """First same-direction adjacent available readings on the same actor;
    enforce the maximum elapsed gap and do not bridge a recorded reset."""
    last = {}
    gaps = []
    for point in sorted(points, key=lambda p: (p["at_ms"], p["actor"])):
        actor = point["actor"]
        previous = last.get(actor)
        direction = point["status"]
        if (direction in ("engine_hp_high", "engine_hp_low") and previous
                and previous["status"] == direction
                and 0 < point["at_ms"] - previous["at_ms"] <= max_gap_ms):
            gaps.append((previous, point))
        last[actor] = point
    return min(gaps, key=lambda p: (p[0]["at_ms"], p[0]["actor"])) if gaps else None


def scenarios(base, matrix):
    yield "as_recorded", deepcopy(base)
    if not matrix:
        return
    # Only the specific recorded H case has these predeclared alternatives.
    if (base.get("profile") != "jcc-19.4" or len(base["board"]) != 2
            or len(base["opponent"]) != 3 or base["board"][0]["hero"] != "凯南"
            or base["opponent"][1]["hero"] != "吉格斯"
            or base["opponent"][1]["at"] != "D6" or base.get("kennen_block")):
        raise ValueError("--kennen-matrix is only defined for the recorded H case")
    for cell in ("D6", "C6"):
        for star, channel in ((False, False), (True, False), (False, True), (True, True)):
            if cell == "D6" and not star and not channel:
                continue
            request = deepcopy(base)
            request["opponent"][1]["at"] = cell
            request["kennen_block"] = {"use_star_tooltip": star,
                                        "share_seraphine_channel": channel}
            yield f"{cell}/star={int(star)}/channel={int(channel)}", request


def replay(binary, request):
    output = subprocess.run([str(binary), "replay", "-"],
                            input=json.dumps(request, ensure_ascii=False), text=True,
                            capture_output=True, check=True)
    return json.loads(output.stdout)


def event_summary(logs, actor, start, end):
    """Aggregate model-side hits in a labelled window over every seed.
    Actual attacks/casts are not present in the saved health observations."""
    groups = defaultdict(Counter)
    cast_packets = Counter()
    for log in logs:
        for hit in log["hits"]:
            if hit["target"] != actor or not start <= hit["tick"] <= end:
                continue
            g = groups[(hit["source"], hit["trigger"], hit["school"])]
            g["packets"] += 1
            if hit["trigger"] == "cast":
                cast_packets[(hit["source"], hit["launched"])] += 1
            for k in ("before_defense", "after_defense", "flat_block", "hp_lost", "absorbed"):
                g[k] += hit[k]
    # All cast launches are included, because an AoE can hit an actor
    # who was not its declared target.
    casts = Counter((c["source"], c.get("target"), c["tick"])
                    for log in logs for c in log["casts"]
                    if start <= c["tick"] <= end)
    n = len(logs)
    return {
        "model_only": True, "from_tick": start, "through_tick": end,
        "auxiliary_slots_may_vary_by_seed": True,
        "cast_hit_launch_ticks": [{"source": s, "launched_tick": t, "mean_packets": v/n}
                                  for (s,t),v in sorted(cast_packets.items())],
        "mean_hits": [{"source": key[0], "trigger": key[1], "school": key[2],
                       **{k: v / n for k, v in sorted(g.items())}}
                      for key, g in sorted(groups.items())],
        "cast_launches": [{"source": s, "target": t, "tick": tick, "mean_count": v/n}
                          for (s,t,tick),v in sorted(casts.items(),
                              key=lambda p:(p[0][2],p[0][0],-1 if p[0][1] is None else p[0][1]))],
    }


def diagnose(binary, request, observations, runs, timing_ms, tolerance_pp, max_gap_ms):
    first_seed = request.get("seed", 0)
    if (type(runs) is not int or type(first_seed) is not int
            or not 1 <= runs <= 4096 or not 0 <= first_seed <= 2**32-runs):
        raise ValueError("invalid fixed seed range (1–4096 runs)")
    count = len(request["board"]) + len(request["opponent"])
    points = []
    seen = set()
    for reading in observations:
        actor, at, obs = reading["actor"], reading["at_ms"], reading["percent"]
        if (type(actor) is not int or not 0 <= actor < count
                or type(at) is not int or at < 0
                or not math.isfinite(obs) or not 0 <= obs <= 100
                or (actor, at) in seen):
            raise ValueError("invalid or duplicate health observation")
        seen.add((actor, at))
        points.append({"actor": actor, "at_ms": at, "observed_pct": obs,
                       "nominal": [], "envelope_min": 100., "envelope_max": 0.,
                       "ended_in_window": 0, "ended_before_nominal": 0})
    if not points:
        raise ValueError("no health observations")
    logs, outcomes = [], Counter()
    step = None
    opening_actors = None
    for i in range(runs):
        trial = deepcopy(request)
        trial["seed"] = first_seed + i
        report = replay(binary, trial)
        if report["seed"] != first_seed + i:
            raise ValueError("replay seed mismatch")
        if report["opening"]["schema"] != "jcc-s19-sim/1":
            raise ValueError("unsupported replay schema")
        opening = report["opening"]
        actors = [{"actor": m["actor"], "name": m["name"], "side": m["side"],
                   "at": m["at"], "star": m["star"]}
                  for m in opening["board"] + opening["opponent"]]
        if [m["actor"] for m in actors] != list(range(count)):
            raise ValueError("inconsistent opening actor indices")
        if step is None:
            step = report["opening"]["tick_ms"]
            if type(step) is not int or step <= 0:
                raise ValueError("invalid replay tick duration")
            opening_actors = actors
        elif step != report["opening"]["tick_ms"] or actors != opening_actors:
            raise ValueError("inconsistent replay tick duration or opening actors")
        frames = report["replay"]["frames"]
        last = len(frames) - 1
        if not frames or report["duration_ms"] != last * step or any(
                frame["tick"] != tick for tick, frame in enumerate(frames)):
            raise ValueError("invalid replay length")
        for point in points:
            low, nearest, high = window(point["at_ms"], step, timing_ms)
            actor = point["actor"]
            nominal = hp_percent(frames[min(nearest, last)]["actors"][actor])
            point["nominal"].append(nominal)
            if last < nearest:
                point["ended_before_nominal"] += 1
            if last <= high:
                point["ended_in_window"] += 1
            values = [hp_percent(frames[t]["actors"][actor])
                      for t in range(min(low, last), min(high, last) + 1)]
            point["envelope_min"] = min(point["envelope_min"], min(values))
            point["envelope_max"] = max(point["envelope_max"], max(values))
        logs.append({k: report["replay"][k] for k in ("hits", "casts")})
        outcomes[report["outcome"]] += 1
    for point in points:
        v = point.pop("nominal")
        point["nominal_mean"] = statistics.mean(v)
        point["nominal_min"] = min(v)
        point["nominal_max"] = max(v)
        point["status"] = classify(point, tolerance_pp)
        point["signed_mean_error_pp"] = point["nominal_mean"] - point["observed_pct"]
    points.sort(key=lambda p: (p["at_ms"], p["actor"]))
    first = persistent(points, max_gap_ms)
    gap = None
    if first:
        a, b = first
        previous = max((p["at_ms"] for p in points if p["actor"] == a["actor"]
                        and p["at_ms"] < a["at_ms"]), default=0)
        start, _, _ = window(previous, step, timing_ms)
        _, _, end = window(b["at_ms"], step, timing_ms)
        gap = {"first": a, "confirmed_at": b, "previous_observation_ms": previous,
               "model_events": event_summary(logs, a["actor"], start, end)}
    return {"request_sha256": digest(request), "first_seed": first_seed,
            "runs": runs, "outcomes": dict(outcomes), "tick_ms": step,
            "opening_actors": opening_actors,
            "first_persistent": gap, "points": points}


def slot_hp_percent(state):
    """Slot-width HP percentage matching the in-game health+shield bar."""
    maximum = state["max_hp"]
    if maximum <= 0:
        raise ValueError("opening actor has no valid max_hp")
    hp = max(0, min(maximum, state["hp"]))
    shield = max(0, state.get("shield", 0))
    denom = max(maximum, hp + shield)
    return 100 * hp / denom


def bind_trace_roster(opening_actors, trace):
    """Bind trace roster instances to engine opening actors by (side, opening_at)."""
    if trace.get("schema") != "jcc-round-trace/1":
        raise ValueError("trace must be jcc-round-trace/1")
    by_slot = {}
    for actor in opening_actors:
        key = (actor["side"], actor["at"])
        if key in by_slot:
            raise ValueError(f"duplicate opening actor binding: {key}")
        by_slot[key] = actor
    actor_by_instance = {}
    unmapped = []
    seen_actors = set()
    for item in trace.get("roster", []):
        instance = item.get("instance")
        if type(instance) is not int or instance < 1:
            raise ValueError("trace roster instance must be a positive integer")
        side, at = item.get("side"), item.get("opening_at")
        if not side or not at:
            unmapped.append({"instance": instance, "reason": "missing_opening_at"})
            continue
        key = (side, at)
        if key not in by_slot:
            raise ValueError(f"trace actor {key} does not bind to opening by (side, opening_at)")
        actor = by_slot[key]
        if actor["actor"] in seen_actors:
            raise ValueError(f"duplicate trace roster binding for {key}")
        hero_id = item.get("hero")
        if hero_id is not None and hero_id != actor["id"]:
            raise ValueError(
                f"trace instance {instance} hero {hero_id} mismatches opening actor {actor['id']} at {key}"
            )
        star = item.get("star")
        if star is not None and star != actor["star"]:
            raise ValueError(
                f"trace instance {instance} star {star} mismatches opening actor {actor['star']} at {key}"
            )
        seen_actors.add(actor["actor"])
        actor_by_instance[instance] = actor["actor"]
    if not actor_by_instance:
        raise ValueError("trace roster has no bindable opening actors")
    return actor_by_instance, unmapped


def extract_trace_signals(opening_actors, trace):
    """Extract clean battle-relative HP, 2D cell, and mana-drop cast windows from trace."""
    actor_by_instance, unmapped = bind_trace_roster(opening_actors, trace)
    start_ms = trace.get("start_ms")
    health, positions, mana_series = [], [], defaultdict(list)
    seen_hp, seen_pos = set(), set()
    for frame in trace.get("frames", []):
        if frame.get("kind", "regular") != "regular":
            continue
        at_ms = frame.get("at_ms")
        if type(at_ms) is not int or at_ms < 0:
            raise ValueError(f"trace frame missing non-negative battle-relative at_ms: {at_ms!r}")
        source_ms = frame.get("source_ms")
        if (type(start_ms) is int and type(source_ms) is int
                and source_ms != start_ms + at_ms):
            raise ValueError(
                f"trace frame source_ms ({source_ms}) != start_ms ({start_ms}) + at_ms ({at_ms})"
            )
        for unit in frame.get("units", []):
            if unit.get("state") != "observed" or unit.get("uncertain"):
                continue
            actor = actor_by_instance.get(unit.get("instance"))
            if actor is None:
                continue
            hp = unit.get("hp_pct")
            if (unit.get("hp_source") == "bar"
                    and isinstance(hp, (int, float)) and math.isfinite(hp) and 0 <= hp <= 100
                    and (actor, at_ms) not in seen_hp):
                seen_hp.add((actor, at_ms))
                health.append({"actor": actor, "at_ms": at_ms, "percent": float(hp)})
            cell = unit.get("cell")
            if (type(cell) is int and 0 <= cell < 56
                    and (actor, at_ms) not in seen_pos):
                seen_pos.add((actor, at_ms))
                positions.append({"actor": actor, "at_ms": at_ms, "cell": cell})
            mana = unit.get("mana_pct")
            if isinstance(mana, (int, float)) and math.isfinite(mana) and 0 <= mana <= 100:
                mana_series[actor].append((at_ms, float(mana)))
    cast_drops = []
    for actor, series in sorted(mana_series.items()):
        series.sort(key=lambda pair: pair[0])
        cast_idx = 0
        for (t0, m0), (t1, m1) in zip(series, series[1:]):
            dt = t1 - t0
            if 0 < dt <= 1500 and m0 >= 60.0 and (m0 - m1) >= 45.0 and m1 <= 35.0:
                cast_drops.append({
                    "actor": actor,
                    "cast_index": cast_idx,
                    "window_ms": [t0, t1],
                    "from_mana_pct": m0,
                    "to_mana_pct": m1,
                })
                cast_idx += 1
    if not health and not positions:
        raise ValueError("trace contains no clean regular observed readings")
    return {
        "actor_by_instance": actor_by_instance,
        "unmapped_instances": unmapped,
        "health": health,
        "positions": positions,
        "cast_drops": cast_drops,
    }


def observations_from_trace(request, trace):
    """Extract clean battle-relative HP observations bound to request by (side, opening_at)."""
    synthetic_opening = []
    for side in ("board", "opponent"):
        for unit in request.get(side, []):
            at = unit.get("at")
            if not isinstance(at, str):
                raise ValueError("request actor missing opening at")
            hero = unit.get("hero")
            synthetic_opening.append({
                "actor": len(synthetic_opening),
                "side": side,
                "at": at,
                "id": hero if type(hero) is int else None,
                "star": unit.get("star", request.get("star")),
            })
    # When request uses hero names instead of numeric IDs, skip hero-ID equality here;
    # full diagnose_trace validates against engine replay["opening"] numeric IDs.
    if any(a["id"] is None for a in synthetic_opening):
        trace_copy = {**trace, "roster": [{**r, "hero": None} for r in trace.get("roster", [])]}
    else:
        trace_copy = trace
    signals = extract_trace_signals(synthetic_opening, trace_copy)
    if not signals["health"]:
        raise ValueError("trace contains no clean regular observed bar readings")
    return signals["health"]


def persistent_positions(pos_points, max_gap_ms):
    last = {}
    gaps = []
    for point in sorted(pos_points, key=lambda p: (p["at_ms"], p["actor"])):
        actor = point["actor"]
        previous = last.get(actor)
        if (point["status"] == "cell_mismatch" and previous
                and previous["status"] == "cell_mismatch"
                and 0 < point["at_ms"] - previous["at_ms"] <= max_gap_ms):
            gaps.append((previous, point))
        last[actor] = point
    return min(gaps, key=lambda p: (p[0]["at_ms"], p[0]["actor"])) if gaps else None


def diagnose_trace(binary, request, trace, runs, timing_ms, tolerance_pp, max_gap_ms):
    """Run fixed-seed replays and compare HP, 2D cell position, and cast-drop timing."""
    first_seed = request.get("seed", 0)
    if (type(runs) is not int or type(first_seed) is not int
            or not 1 <= runs <= 4096 or not 0 <= first_seed <= 2**32 - runs):
        raise ValueError("invalid fixed seed range (1–4096 runs)")
    count = len(request["board"]) + len(request["opponent"])
    logs, outcomes, durations = [], Counter(), []
    score_damage = defaultdict(list)
    step = None
    opening_actors = None
    signals = None
    hp_points = []
    pos_points = []
    cast_checks = []
    mana_caps = {}

    for i in range(runs):
        trial = deepcopy(request)
        trial["seed"] = first_seed + i
        report = replay(binary, trial)
        if report["seed"] != first_seed + i:
            raise ValueError("replay seed mismatch")
        if report["opening"]["schema"] != "jcc-s19-sim/1":
            raise ValueError("unsupported replay schema")
        opening = report["opening"]
        actors = [{"actor": m["actor"], "id": m["id"], "name": m["name"],
                   "side": m["side"], "at": m["at"], "star": m["star"]}
                  for m in opening["board"] + opening["opponent"]]
        if [m["actor"] for m in actors] != list(range(count)):
            raise ValueError("inconsistent opening actor indices")
        frames = report["replay"]["frames"]
        last = len(frames) - 1
        tick_ms = opening["tick_ms"]
        if type(tick_ms) is not int or tick_ms <= 0:
            raise ValueError("invalid replay tick duration")
        if not frames or report["duration_ms"] != last * tick_ms or any(
                frame["tick"] != tick for tick, frame in enumerate(frames)):
            raise ValueError("invalid replay length")
        if step is None:
            step = tick_ms
            opening_actors = actors
            mana_caps = {a: frames[0]["actors"][a]["mana_cap"] for a in range(count)}
            signals = extract_trace_signals(opening_actors, trace)
            hp_points = [
                {"actor": r["actor"], "at_ms": r["at_ms"], "observed_pct": r["percent"],
                 "nominal": [], "raw_nominal": [], "envelope_min": 100., "envelope_max": 0.,
                 "ended_in_window": 0, "ended_before_nominal": 0}
                for r in signals["health"]
            ]
            pos_points = [
                {"actor": r["actor"], "at_ms": r["at_ms"], "observed_cell": r["cell"],
                 "engine_cells": set(), "ended_in_window": 0}
                for r in signals["positions"]
            ]
            cast_checks = [
                {**c, "engine_cast_ms": [], "ended_before_window": 0}
                for c in signals["cast_drops"]
                if mana_caps.get(c["actor"], 0) > 0
            ]
        elif step != tick_ms or actors != opening_actors:
            raise ValueError("inconsistent replay tick duration or opening actors")

        for point in hp_points:
            low, nearest, high = window(point["at_ms"], step, timing_ms)
            actor = point["actor"]
            nom_state = frames[min(nearest, last)]["actors"][actor]
            point["nominal"].append(slot_hp_percent(nom_state))
            point["raw_nominal"].append(hp_percent(nom_state))
            if last < nearest:
                point["ended_before_nominal"] += 1
            if last <= high:
                point["ended_in_window"] += 1
            values = [slot_hp_percent(frames[t]["actors"][actor])
                      for t in range(min(low, last), min(high, last) + 1)]
            point["envelope_min"] = min(point["envelope_min"], min(values))
            point["envelope_max"] = max(point["envelope_max"], max(values))

        for point in pos_points:
            low, _, high = window(point["at_ms"], step, timing_ms)
            actor = point["actor"]
            if last <= high:
                point["ended_in_window"] += 1
            for t in range(min(low, last), min(high, last) + 1):
                point["engine_cells"].add(frames[t]["actors"][actor]["cell"])

        actor_casts = defaultdict(list)
        for cast in report["replay"]["casts"]:
            actor_casts[cast["source"]].append(cast["tick"] * step)
        for check in cast_checks:
            times = actor_casts.get(check["actor"], [])
            if report["duration_ms"] < check["window_ms"][0]:
                check["ended_before_window"] += 1
            if check["cast_index"] < len(times):
                check["engine_cast_ms"].append(times[check["cast_index"]])

        logs.append({k: report["replay"][k] for k in ("hits", "casts", "movements")})
        outcomes[report["outcome"]] += 1
        durations.append(report["duration_ms"])
        for row in report.get("scores", []):
            score_damage[row["actor"]].append(row["damage"])

    for point in hp_points:
        v = point.pop("nominal")
        raw_v = point.pop("raw_nominal")
        point["nominal_mean"] = statistics.mean(v)
        point["nominal_min"] = min(v)
        point["nominal_max"] = max(v)
        point["raw_nominal_mean"] = statistics.mean(raw_v)
        point["status"] = classify(point, tolerance_pp)
        point["signed_mean_error_pp"] = point["nominal_mean"] - point["observed_pct"]
    hp_points.sort(key=lambda p: (p["at_ms"], p["actor"]))
    non_terminal_hp = [p for p in hp_points if not p["ended_in_window"]]
    health_mae_pp = (
        statistics.mean(abs(p["signed_mean_error_pp"]) for p in non_terminal_hp)
        if non_terminal_hp else None
    )

    first_hp = persistent(hp_points, max_gap_ms)
    hp_gap = None
    if first_hp:
        a, b = first_hp
        previous = max((p["at_ms"] for p in hp_points if p["actor"] == a["actor"]
                        and p["at_ms"] < a["at_ms"]), default=0)
        start, _, _ = window(previous, step, timing_ms)
        _, _, end = window(b["at_ms"], step, timing_ms)
        hp_gap = {"first": a, "confirmed_at": b, "previous_observation_ms": previous,
                  "model_events": event_summary(logs, a["actor"], start, end)}

    for point in pos_points:
        cells = sorted(point["engine_cells"])
        point["engine_cells"] = cells
        if point["ended_in_window"]:
            point["status"] = "terminal_overlap"
        elif point["observed_cell"] not in cells:
            point["status"] = "cell_mismatch"
        else:
            point["status"] = "within_envelope"
    pos_points.sort(key=lambda p: (p["at_ms"], p["actor"]))
    first_pos = persistent_positions(pos_points, max_gap_ms)
    pos_gap = None
    if first_pos:
        a, b = first_pos
        previous = max((p["at_ms"] for p in pos_points if p["actor"] == a["actor"]
                        and p["at_ms"] < a["at_ms"]), default=0)
        start, _, _ = window(previous, step, timing_ms)
        _, _, end = window(b["at_ms"], step, timing_ms)
        pos_gap = {"first": a, "confirmed_at": b, "previous_observation_ms": previous,
                   "model_events": event_summary(logs, a["actor"], start, end)}

    cast_results = []
    for check in sorted(cast_checks, key=lambda c: (c["window_ms"][0], c["actor"], c["cast_index"])):
        times = check["engine_cast_ms"]
        w0, w1 = check["window_ms"]
        if check["ended_before_window"]:
            status = "terminal_overlap"
        elif not times:
            status = "engine_missing_cast"
        elif max(times) < w0 - timing_ms:
            status = "engine_cast_early"
        elif min(times) > w1 + timing_ms:
            status = "engine_cast_late"
        else:
            status = "within_envelope"
        cast_results.append({
            "actor": check["actor"],
            "cast_index": check["cast_index"],
            "window_ms": check["window_ms"],
            "from_mana_pct": check["from_mana_pct"],
            "to_mana_pct": check["to_mana_pct"],
            "engine_cast_rate": len(times) / runs,
            "engine_min_ms": min(times) if times else None,
            "engine_max_ms": max(times) if times else None,
            "engine_mean_ms": statistics.mean(times) if times else None,
            "ended_before_window": check["ended_before_window"],
            "status": status,
        })
    divergent_casts = [c for c in cast_results if c["status"] not in ("within_envelope", "terminal_overlap")]
    cast_gap = None
    if divergent_casts:
        c = divergent_casts[0]
        start, _, _ = window(max(0, c["window_ms"][0] - 1000), step, timing_ms)
        _, _, end = window(c["window_ms"][1], step, timing_ms)
        cast_gap = {"cast": c, "model_events": event_summary(logs, c["actor"], start, end)}

    candidates = []
    if hp_gap:
        candidates.append(("hp", hp_gap["first"]["at_ms"], hp_gap["confirmed_at"]["at_ms"],
                           hp_gap["first"]["actor"], hp_gap["model_events"]))
    if pos_gap:
        candidates.append(("position", pos_gap["first"]["at_ms"], pos_gap["confirmed_at"]["at_ms"],
                           pos_gap["first"]["actor"], pos_gap["model_events"]))
    if cast_gap:
        w0, w1 = cast_gap["cast"]["window_ms"]
        candidates.append(("cast", w0, w1, cast_gap["cast"]["actor"], cast_gap["model_events"]))
    earliest = None
    if candidates:
        kind, first_ms, confirmed_ms, actor, events = min(candidates, key=lambda x: (x[1], x[2], x[3], x[0]))
        earliest = {
            "dimension": kind,
            "actor": actor,
            "first_ms": first_ms,
            "confirmed_ms": confirmed_ms,
            "model_events": events,
        }

    mean_damage_by_actor = {
        actor: statistics.mean(vals) for actor, vals in sorted(score_damage.items())
    }
    return {
        "request_sha256": digest(request),
        "first_seed": first_seed,
        "runs": runs,
        "outcomes": dict(outcomes),
        "duration_mean_ms": statistics.mean(durations) if durations else None,
        "mean_damage_by_actor": mean_damage_by_actor,
        "tick_ms": step,
        "opening_actors": opening_actors,
        "unmapped_instances": signals["unmapped_instances"],
        "health_mae_pp": health_mae_pp,
        "first_persistent": hp_gap,
        "first_position_divergence": pos_gap,
        "first_cast_divergence": cast_gap,
        "earliest_divergence": earliest,
        "first_divergence_ms": earliest["first_ms"] if earliest else None,
        "points": hp_points,
        "position_points": pos_points,
        "cast_checks": cast_results,
    }


def burst(video, burst_dir, start_ms, t_div):
    """Write a 4-fps two-second burst around battle-relative t_div (ms)."""
    if video is None or burst_dir is None or t_div is None:
        return None
    video = Path(video).resolve()
    if not video.is_file():
        raise ValueError("--video does not exist")
    target = Path(burst_dir)
    target.mkdir(parents=True, exist_ok=True)
    for stale in target.glob("frame-*.png"):
        stale.unlink()
    center = (start_ms + t_div) / 1000
    begin = max(0.0, center - 1.0)
    pattern = str(target / "frame-%02d.png")
    proc = subprocess.run([
        "ffmpeg", "-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe",
        "-y", "-ss", f"{begin:.3f}", "-noautorotate", "-i", str(video),
        "-t", "2", "-map", "0:v:0", "-an", "-sn", "-dn", "-vf", "fps=4", pattern,
    ], capture_output=True, text=True)
    if proc.returncode:
        raise RuntimeError(proc.stderr.strip() or "ffmpeg burst failed")
    return {"video": str(video), "from_ms": round(begin * 1000),
            "through_ms": round((begin + 2) * 1000), "fps": 4,
            "frames": sorted(str(p) for p in target.glob("frame-*.png"))}


def direct_case(request_path, trace_path, runs_override=None):
    request_doc = json.loads(Path(request_path).read_text())
    trace = json.loads(Path(trace_path).read_text())
    request = request_doc.get("request", request_doc)
    runs = int(runs_override if runs_override is not None
               else request_doc.get("runs", request.get("runs", 64)))
    return request, runs, trace


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", type=Path, nargs="?")
    parser.add_argument("--request", type=Path,
                        help="direct engine request JSON, paired with --trace")
    parser.add_argument("--trace", type=Path,
                        help="jcc-round-trace/1 JSON from export_round_pack")
    parser.add_argument("--runs", type=int,
                        help="override seed count in --request/--trace mode (default 64)")
    parser.add_argument("--video", type=Path,
                        help="debug-only source video for a first-divergence burst")
    parser.add_argument("--burst-dir", type=Path,
                        help="debug-only output directory for the 4-fps burst")
    parser.add_argument("--out", type=Path,
                        help="optional JSON output file")
    parser.add_argument("--binary", type=Path, default=ROOT/"target/release/jcc-s19-sim")
    parser.add_argument("--timing-ms", type=int, default=333)
    parser.add_argument("--tolerance-pp", type=float, default=5.)
    parser.add_argument("--max-gap-ms", type=int, default=2000)
    parser.add_argument("--kennen-matrix", action="store_true")
    args = parser.parse_args()
    if bool(args.request) != bool(args.trace):
        parser.error("--request and --trace must be supplied together")
    if not args.case and not args.request:
        parser.error("provide CASE or --request/--trace")
    if (not 0 <= args.timing_ms <= 5000 or not 0 <= args.tolerance_pp <= 100
            or args.max_gap_ms <= 0):
        parser.error("invalid sensitivity assumptions")
    if args.request:
        if bool(args.video) != bool(args.burst_dir):
            parser.error("--video 与 --burst-dir 必须同时提供")
        request, runs, trace = direct_case(args.request, args.trace, args.runs)
        binary = args.binary.resolve()
        scenario = diagnose_trace(binary, request, trace, runs,
                                  args.timing_ms, args.tolerance_pp, args.max_gap_ms)
        result = {
            "schema": "jcc-calibration-diagnosis/1", "mode": "request-trace",
            "request_sha256": digest(request),
            "trace_sha256": hashlib.sha256(args.trace.read_bytes()).hexdigest(),
            "binary_sha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
            "timing_ms": args.timing_ms, "tolerance_pp": args.tolerance_pp,
            "max_gap_ms": args.max_gap_ms, "runs": runs,
            "limits": ["仅使用 regular + observed + !uncertain 的干净读数（血条另要求 hp_source=bar）",
                       "录像身份按 (side, opening_at) 与引擎开局对齐并校验英雄与星级",
                       "血条按槽宽口径 hp / max(max_hp, hp + shield) 对齐",
                       "首分歧和 burst 是机制调查证据，不构成独立准确率"],
            "scenarios": {"as_recorded": scenario},
        }
        earliest = scenario.get("earliest_divergence")
        if earliest:
            t_div = earliest["first_ms"]
            result["first_divergence_ms"] = t_div
            result["first_divergence_dimension"] = earliest["dimension"]
            if args.video and args.burst_dir:
                result["burst"] = burst(args.video, args.burst_dir,
                                         trace.get("start_ms", 0), t_div)
                (Path(args.burst_dir) / "engine-window.json").write_text(
                    json.dumps({"model_only": True,
                                "dimension": earliest["dimension"],
                                "actor": earliest["actor"],
                                "first_divergence_ms": t_div,
                                "confirmed_ms": earliest["confirmed_ms"],
                                "event_summary": earliest.get("model_events")},
                               ensure_ascii=False, indent=2) + "\n")
        output = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False)
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(output + "\n")
        print(output)
        return
    source = args.case.read_bytes()
    case = json.loads(source)
    actual_end = case["actual"].get("duration_ms")
    if actual_end is not None and any(p["at_ms"] > actual_end for p in case["actual"]["health"]):
        parser.error("health observation later than actual battle end")
    binary = args.binary.resolve()
    result = {
        "schema": "jcc-calibration-diagnosis/1",
        "case_sha256": hashlib.sha256(source).hexdigest(),
        "binary_sha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
        "timing_ms": args.timing_ms, "tolerance_pp": args.tolerance_pp,
        "max_gap_ms": args.max_gap_ms,
        "limits": ["retrospective health measurements, not independent prediction validation",
                   "timing and percentage tolerances are sensitivity assumptions, not calibrated errors",
                   "tested seed/time extrema are not statistical confidence limits",
                   "only model-side events are recorded; no causal mechanism claim"],
        "scenarios": {},
    }
    for label, request in scenarios(case["request"], args.kennen_matrix):
        result["scenarios"][label] = diagnose(binary, request, case["actual"]["health"],
            case["runs"], args.timing_ms, args.tolerance_pp, args.max_gap_ms)
    print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
