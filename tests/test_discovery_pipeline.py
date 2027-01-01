import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
BINARY = ROOT / "target/release/jcc-s19-sim"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import diagnose_calibration as diag  # noqa: E402
import eval_discovery as ev  # noqa: E402


def sample_request():
    case = json.loads((ROOT / "examples/observed-timed.json").read_text())
    req = dict(case["request"])
    req["seed"] = 9000
    return req, case["actual"]


def build_trace_from_replay(request, start_ms=47725, perturb_hp=None, perturb_cell=None, perturb_mana=None):
    """Build a valid jcc-round-trace/1 from a real replay so baseline has zero divergence,
    then optionally inject exact HP, cell, or mana perturbations."""
    report = diag.replay(BINARY, request)
    opening = report["opening"]
    actors = opening["board"] + opening["opponent"]
    step = opening["tick_ms"]
    frames = report["replay"]["frames"]
    roster = []
    for idx, actor in enumerate(actors, start=1):
        roster.append({
            "instance": idx,
            "side": actor["side"],
            "opening_at": actor["at"],
            "star": actor["star"],
            "hero": actor["id"],
            "items": actor.get("items", []),
            "detected_slots": len(actor.get("items", [])),
            "last_seen_ms": report["duration_ms"],
            "coverage": {},
        })
    trace_frames = []
    for tick in range(0, len(frames), 2):
        at_ms = tick * step
        units = []
        for idx, actor in enumerate(actors, start=1):
            a_idx = actor["actor"]
            st = frames[tick]["actors"][a_idx]
            hp_pct = round(diag.slot_hp_percent(st), 1)
            cell = st["cell"]
            mana_cap = st["mana_cap"]
            mana_pct = round(100.0 * st["mana"] / mana_cap, 1) if mana_cap > 0 else 0.0
            if perturb_hp and (a_idx, at_ms) in perturb_hp:
                hp_pct = perturb_hp[(a_idx, at_ms)]
            if perturb_cell and (a_idx, at_ms) in perturb_cell:
                cell = perturb_cell[(a_idx, at_ms)]
            if perturb_mana and (a_idx, at_ms) in perturb_mana:
                mana_pct = perturb_mana[(a_idx, at_ms)]
            units.append({
                "instance": idx,
                "state": "observed",
                "cell": cell,
                "half": "board" if cell >= 28 else "opponent",
                "at": actor["at"],
                "uncertain": False,
                "bar_index": idx - 1,
                "hp_pct": hp_pct,
                "hp_source": "bar",
                "mana_pct": mana_pct,
            })
        trace_frames.append({
            "at_ms": at_ms,
            "source_ms": start_ms + at_ms,
            "kind": "regular",
            "bars": [],
            "units": units,
            "unassigned": [],
            "anonymous": [],
        })
    return {
        "schema": "jcc-round-trace/1",
        "source": "recording",
        "stage": request["round"],
        "start_ms": start_ms,
        "duration_ms": report["duration_ms"],
        "step_ms": step * 2,
        "width": 1440,
        "height": 810,
        "opening_reviewed": True,
        "coverage": {},
        "roster": roster,
        "frames": trace_frames,
        "result": {
            "outcome": report["outcome"],
            "duration_ms": report["duration_ms"],
            "damage": [s["damage"] for s in report["scores"] if s["side"] == "board"],
        },
    }, report


class TestDiscoveryPipeline(unittest.TestCase):
    def test_slot_hp_percent_accounts_for_shield_compression(self):
        self.assertAlmostEqual(diag.slot_hp_percent({"hp": 1000, "max_hp": 1000, "shield": 0}), 100.0)
        self.assertAlmostEqual(diag.slot_hp_percent({"hp": 1000, "max_hp": 1000, "shield": 250}), 80.0)
        self.assertAlmostEqual(diag.slot_hp_percent({"hp": 500, "max_hp": 1000, "shield": 200}), 50.0)

    def test_trace_uses_battle_relative_at_ms_and_detects_hp_divergence(self):
        req, _ = sample_request()
        # Use a large start_ms (120_000 ms) so mixing source_ms into battle time would break completely.
        trace, _ = build_trace_from_replay(
            req,
            start_ms=120000,
            perturb_hp={(0, 5000): 10.0, (0, 5500): 10.0},
        )
        scenario = diag.diagnose_trace(BINARY, req, trace, runs=1, timing_ms=250, tolerance_pp=5.0, max_gap_ms=1000)
        self.assertIsNotNone(scenario["first_persistent"])
        self.assertEqual(scenario["first_persistent"]["first"]["actor"], 0)
        self.assertEqual(scenario["first_persistent"]["first"]["at_ms"], 5000)
        self.assertEqual(scenario["first_persistent"]["confirmed_at"]["at_ms"], 5500)
        self.assertEqual(scenario["first_divergence_ms"], 5000)
        self.assertEqual(scenario["earliest_divergence"]["dimension"], "hp")
        self.assertIsNotNone(scenario["health_mae_pp"])
        self.assertGreater(scenario["health_mae_pp"], 0.0)

    def test_trace_detects_2d_position_divergence(self):
        req, _ = sample_request()
        trace, _ = build_trace_from_replay(
            req,
            start_ms=47725,
            perturb_cell={(1, 2000): 0, (1, 2500): 0},
        )
        scenario = diag.diagnose_trace(BINARY, req, trace, runs=1, timing_ms=250, tolerance_pp=5.0, max_gap_ms=1000)
        self.assertIsNotNone(scenario["first_position_divergence"])
        self.assertEqual(scenario["first_position_divergence"]["first"]["actor"], 1)
        self.assertEqual(scenario["first_position_divergence"]["first"]["at_ms"], 2000)
        self.assertEqual(scenario["earliest_divergence"]["dimension"], "position")
        self.assertEqual(scenario["first_divergence_ms"], 2000)

    def test_trace_detects_cast_drop_divergence_and_ignores_zero_mana_cap(self):
        req, _ = sample_request()
        # Actor 1 (Yunara) has mana_cap > 0 and casts around 4250ms; inject an early cast drop at 500->1000ms.
        # Actor 0 (Kennen) has mana_cap == 0; injecting mana drop on actor 0 must be ignored.
        trace, _ = build_trace_from_replay(
            req,
            start_ms=47725,
            perturb_mana={(0, 500): 90.0, (0, 1000): 0.0, (1, 500): 95.0, (1, 1000): 5.0},
        )
        scenario = diag.diagnose_trace(BINARY, req, trace, runs=1, timing_ms=250, tolerance_pp=5.0, max_gap_ms=1000)
        self.assertIsNotNone(scenario["first_cast_divergence"])
        cast = scenario["first_cast_divergence"]["cast"]
        self.assertEqual(cast["actor"], 1)
        self.assertEqual(cast["window_ms"], [500, 1000])
        self.assertEqual(cast["status"], "engine_cast_late")
        self.assertTrue(all(c["actor"] != 0 for c in scenario["cast_checks"]))
        self.assertEqual(scenario["earliest_divergence"]["dimension"], "cast")

    def test_trace_rejects_mismatched_source_ms_and_hero_id(self):
        req, _ = sample_request()
        trace, _ = build_trace_from_replay(req, start_ms=50000)
        bad_time = json.loads(json.dumps(trace))
        bad_time["frames"][1]["source_ms"] = 999999
        with self.assertRaises(ValueError):
            diag.diagnose_trace(BINARY, req, bad_time, runs=1, timing_ms=250, tolerance_pp=5.0, max_gap_ms=1000)

        bad_hero = json.loads(json.dumps(trace))
        bad_hero["roster"][0]["hero"] = 1553  # Kayn instead of Kennen
        with self.assertRaises(ValueError):
            diag.diagnose_trace(BINARY, req, bad_hero, runs=1, timing_ms=250, tolerance_pp=5.0, max_gap_ms=1000)

    def test_eval_discovery_computes_real_metrics_match_weighting_and_blocks_split_overlap(self):
        req, _ = sample_request()
        trace_ok, report = build_trace_from_replay(req, start_ms=47725)
        trace_div, _ = build_trace_from_replay(
            req, start_ms=47725, perturb_hp={(0, 5000): 10.0, (0, 5500): 10.0}
        )
        labels = {
            "outcome": report["outcome"],
            "duration_ms": report["duration_ms"],
            "units": [
                {"actor": s["actor"], "damage": s["damage"]}
                for s in report["scores"]
                if s["side"] == "board"
            ],
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Match A has 2 rounds (one clean, one diverged), Match B has 1 round (clean) -> tests match weighting.
            for match_id, stage, tr in (
                ("match_a", "2-1", trace_ok),
                ("match_a", "2-2", trace_div),
                ("match_b", "2-1", trace_ok),
            ):
                p = root / "packs" / match_id / stage
                p.mkdir(parents=True)
                (p / "request.json").write_text(json.dumps(req))
                (p / "labels.json").write_text(json.dumps(labels))
                (p / "trace.json").write_text(json.dumps(tr))
            (root / "splits.json").write_text(json.dumps({
                "discovery_debug": ["match_a", "match_b"],
                "discovery_holdout": [],
            }))
            res = ev.evaluate_root(root, BINARY, runs=1, timing_ms=250, tolerance_pp=5.0, max_gap_ms=1000)
            dbg = res["sets"]["discovery_debug"]
            hld = res["sets"]["discovery_holdout"]
            self.assertEqual(dbg["status"], "ok")
            self.assertEqual(dbg["n_cases"], 3)
            self.assertEqual(dbg["n_matches"], 2)
            self.assertEqual(dbg["mean_brier"], 0.0)
            self.assertEqual(dbg["match_weighted_brier"], 0.0)
            self.assertEqual(dbg["duration_mae_ms"], 0.0)
            self.assertEqual(dbg["damage_mae"], 0.0)
            self.assertIsNotNone(dbg["health_mae_pp"])
            self.assertGreater(dbg["health_mae_pp"], 0.0)
            self.assertAlmostEqual(dbg["first_divergence_rate"], 1 / 3)
            self.assertEqual(dbg["median_first_divergence_ms"], 5000)
            self.assertEqual(dbg["earliest_by_dimension"], {"hp": 1, "position": 0, "cast": 0})
            self.assertEqual(hld["status"], "insufficient_data")

            # Cross-split overlap must fail loudly.
            (root / "splits.json").write_text(json.dumps({
                "discovery_debug": ["match_a"],
                "discovery_holdout": ["match_a"],
            }))
            with self.assertRaises(ValueError):
                ev.evaluate_root(root, BINARY, runs=1)

    def test_cli_request_trace_mode_runs_cleanly(self):
        req, _ = sample_request()
        trace, _ = build_trace_from_replay(
            req, start_ms=47725, perturb_hp={(0, 5000): 10.0, (0, 5500): 10.0}
        )
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp)
            req_path, trace_path = p / "request.json", p / "trace.json"
            req_path.write_text(json.dumps(req))
            trace_path.write_text(json.dumps(trace))
            proc = subprocess.run(
                [sys.executable, str(TOOLS / "diagnose_calibration.py"),
                 "--request", str(req_path), "--trace", str(trace_path), "--runs", "1"],
                capture_output=True, text=True, check=True,
            )
            payload = json.loads(proc.stdout)
            self.assertEqual(payload["mode"], "request-trace")
            self.assertEqual(payload["first_divergence_ms"], 5000)
            self.assertEqual(payload["first_divergence_dimension"], "hp")


if __name__ == "__main__":
    unittest.main()
