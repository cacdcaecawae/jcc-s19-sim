"""Training-set schema, split isolation and deterministic fit checks."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
TRAINING = ROOT / "data" / "training"
sys.path.insert(0, str(ROOT / "tools"))
import fit_rules
import evolve_rules


class TrainingFitTests(unittest.TestCase):
    def test_manifest_cases_are_valid_and_match_ids_do_not_leak(self):
        manifest, cases = fit_rules.load_cases(TRAINING)
        self.assertEqual(manifest["schema"], "jcc-training-manifest/1")
        self.assertEqual(len(cases), 5)
        self.assertEqual(len({case["match_id"] for case in cases}), 3)
        by_match = {}
        for case in cases:
            self.assertTrue(case["source_url"].startswith("https://"))
            self.assertGreaterEqual(case["video_timestamp_s"], 0)
            self.assertIn(case["patch_confidence"], {"low", "medium", "high"})
            self.assertIn(case["split"], fit_rules.SPLITS)
            by_match.setdefault(case["match_id"], set()).add(case["split"])
            self.assertIn("board", case["request"])
            self.assertIn("opponent", case["request"])
            self.assertIn("unknown_notes", case["actual"])
        self.assertTrue(all(len(splits) == 1 for splits in by_match.values()), by_match)

    def test_each_request_passes_engine_check(self):
        binary = next((path for path in (
            ROOT / "target" / "release" / "jcc-s19-sim",
            ROOT / "target" / "debug" / "jcc-s19-sim",
        ) if path.is_file()), None)
        if binary is None:
            self.skipTest("release binary is not built")
        _, cases = fit_rules.load_cases(TRAINING)
        for index, case in enumerate(cases):
            request = dict(case["request"])
            request["seed"] = 12000 + index
            result = fit_rules.run_json(binary, "check", request)
            self.assertIn("board", result, case["case_id"])
            self.assertIn("opponent", result, case["case_id"])

    def test_evolution_holdout_guard_rejects_train_only_overfit(self):
        accepted, reason = evolve_rules.accept_candidate(0.40, 0.11, 0.50, 0.10)
        self.assertFalse(accepted)
        self.assertEqual(reason, "holdout_loss_regressed")
        accepted, reason = evolve_rules.accept_candidate(0.40, 0.10, 0.50, 0.10)
        self.assertTrue(accepted)
        self.assertEqual(reason, "promoted")

    def test_evolution_defaults_to_full_holdout_coverage_and_records_metric(self):
        self.assertEqual(evolve_rules.holdout_limit(8, None), 8)
        self.assertEqual(evolve_rules.holdout_limit(8, 3), 3)
        protocol = evolve_rules.evaluation_protocol(8, None)
        self.assertEqual(protocol["loss_metric"], "loss_match_weighted")
        self.assertEqual(protocol["holdout_policy"], "all_candidates")
        self.assertEqual(protocol["holdout_checked_count"], 8)
        self.assertEqual(protocol["holdout_coverage"], 1.0)
        partial = evolve_rules.evaluation_protocol(8, 3)
        self.assertEqual(partial["holdout_policy"], "top_train")
        self.assertEqual(partial["holdout_checked_count"], 3)
        self.assertEqual(partial["holdout_coverage"], 3 / 8)

    def test_evolution_rejects_nonfinite_promotion_scores(self):
        for bad in (float("inf"), float("-inf"), float("nan")):
            for index in range(4):
                scores = [0.40, 0.10, 0.50, 0.10]
                scores[index] = bad
                with self.subTest(index=index, score=bad):
                    self.assertEqual(
                        evolve_rules.accept_candidate(*scores),
                        (False, "nonfinite_loss"),
                    )

    def test_required_holdout_report_must_have_cases_matches_and_finite_loss(self):
        train = {"split": "train", "cases": 1, "matches": 1, "loss_match_weighted": 0.4}
        for holdout in (
            {"split": "holdout", "cases": 0, "matches": 0, "loss_match_weighted": None},
            {"split": "holdout", "cases": 1, "matches": 1, "loss_match_weighted": float("inf")},
            {"split": "holdout", "cases": 1, "matches": 1, "loss_match_weighted": float("nan")},
        ):
            report = {"splits": [train, holdout]}
            with self.subTest(holdout=holdout):
                with self.assertRaises(ValueError):
                    evolve_rules.train_holdout(report)
                self.assertEqual(evolve_rules.train_holdout(report, ["train"]), (0.4, None))

    def test_train_only_manifest_cannot_emit_evolved_genome(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            case = json.loads((TRAINING / "cola12-A-2-1.json").read_text())
            (root / "train.json").write_text(json.dumps(case))
            (root / "manifest.json").write_text(json.dumps({
                "schema": "jcc-training-manifest/1", "cases": ["train.json"],
            }))
            output = root / "out"
            result = subprocess.run([
                sys.executable, str(ROOT / "tools" / "evolve_rules.py"),
                "--root", str(root), "--binary", sys.executable,
                "--out-dir", str(output), "--evolved-out", str(output / "genome.json"),
                "--generations", "1", "--population", "1", "--runs", "1",
            ], cwd=ROOT, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("holdout requires at least one independent match", result.stderr)
            self.assertFalse((output / "genome.json").exists())
            self.assertFalse((output / "history.json").exists())

    def test_evolution_history_distinguishes_candidate_and_match_coverage(self):
        binary = next((path for path in (
            ROOT / "target" / "release" / "jcc-s19-sim",
            ROOT / "target" / "debug" / "jcc-s19-sim",
        ) if path.is_file()), None)
        if binary is None:
            self.skipTest("engine binary is not built")
        with tempfile.TemporaryDirectory() as temp:
            for mode, expected in (([], 4), (["--holdout-top", "1"], 2)):
                out = Path(temp) / str(expected)
                subprocess.run([
                    sys.executable, str(ROOT / "tools" / "evolve_rules.py"),
                    "--binary", str(binary), "--generations", "2",
                    "--population", "2", "--runs", "1",
                    "--out-dir", str(out), "--evolved-out", str(out / "genome.json"),
                    *mode,
                ], cwd=ROOT, check=True, capture_output=True, text=True)
                def reject_constant(value):
                    raise ValueError(f"nonfinite JSON constant: {value}")
                history = json.loads((out / "history.json").read_text(), parse_constant=reject_constant)
                protocol = history["evaluation_protocol"]
                self.assertEqual(protocol["candidate_count"], 4)
                self.assertEqual(protocol["holdout_checked_count"], expected)
                self.assertEqual(protocol["holdout_coverage"], expected / 4)
                self.assertEqual(protocol["holdout_case_count"], 3)
                self.assertEqual(protocol["holdout_match_count"], 1)
                self.assertEqual(protocol["holdout_role"], "development_validation")
                for generation in history["generations"]:
                    for candidate in generation["candidates"]:
                        if not candidate["holdout_checked"]:
                            self.assertIsNone(candidate["holdout_loss"])

    def test_fit_report_is_deterministic_for_fixed_seed(self):
        binary = next((path for path in (
            ROOT / "target" / "release" / "jcc-s19-sim",
            ROOT / "target" / "debug" / "jcc-s19-sim",
        ) if path.is_file()), None)
        if binary is None:
            self.skipTest("release binary is not built")
        command = [sys.executable, str(ROOT / "tools" / "fit_rules.py"), "--runs", "2", "--seed-base", "9100", "--skip-check"]
        first = subprocess.run(command, cwd=ROOT, check=True, capture_output=True, text=True)
        second = subprocess.run(command, cwd=ROOT, check=True, capture_output=True, text=True)
        first_json = json.loads(first.stdout)
        second_json = json.loads(second.stdout)
        self.assertEqual(first_json, second_json)
        self.assertEqual(first_json["seed_base"], 9100)
        self.assertEqual(first_json["case_count"], 5)
        digest = hashlib.sha256(first.stdout.encode()).hexdigest()
        self.assertEqual(digest, hashlib.sha256(second.stdout.encode()).hexdigest())

    def test_split_scoring_reuses_all_split_case_seeds(self):
        binary = next((path for path in (
            ROOT / "target" / "release" / "jcc-s19-sim",
            ROOT / "target" / "debug" / "jcc-s19-sim",
        ) if path.is_file()), None)
        if binary is None:
            self.skipTest("release binary is not built")
        common = [sys.executable, str(ROOT / "tools" / "fit_rules.py"), "--runs", "2", "--seed-base", "9200", "--skip-check"]
        all_report = json.loads(subprocess.run(common, cwd=ROOT, check=True, capture_output=True, text=True).stdout)
        train_report = json.loads(subprocess.run(common + ["--splits", "train"], cwd=ROOT, check=True, capture_output=True, text=True).stdout)
        all_train = next(row for row in all_report["splits"] if row["split"] == "train")
        selected_train = next(row for row in train_report["splits"] if row["split"] == "train")
        self.assertEqual(all_train, selected_train)

    def test_select_population_covers_all_eight_genes_and_never_repeats(self):
        base = evolve_rules.default_genome()
        visited = {evolve_rules.canonical(base)}
        seen_genes = set()
        total_candidates = 0
        for gen in range(1, 5):
            pop = evolve_rules.select_population(
                current=base, elites=[base], manual=[], visited=visited, size=8, seed=5000 * 31 + gen
            )
            self.assertEqual(len(pop), 8)
            for cand in pop:
                key = evolve_rules.canonical(cand)
                self.assertNotIn(key, visited, f"duplicate candidate in gen {gen}")
                visited.add(key)
                seen_genes.update(evolve_rules.changed_genes(base, cand))
            if gen == 1:
                self.assertEqual(seen_genes, set(evolve_rules.ALL_GENES))
            total_candidates += len(pop)
        self.assertEqual(total_candidates, 32)
        self.assertEqual(len(visited), 33)

    def test_fit_rules_scores_2d_positions_slot_hp_and_trace_cast_drops(self):
        self.assertEqual(fit_rules.hex_distance(0, 0), 0)
        self.assertEqual(fit_rules.hex_distance(0, 1), 1)
        self.assertAlmostEqual(fit_rules.slot_hp_percent({"hp": 1000, "max_hp": 1000, "shield": 250}), 80.0)
        fake_report = {
            "outcome": "board",
            "duration_ms": 5000,
            "opening": {
                "board": [{"actor": 0, "id": 1562, "side": "board", "at": "D1", "star": 1}],
                "opponent": [{"actor": 1, "id": 1554, "side": "opponent", "at": "A4", "star": 2}],
            },
            "scores": [
                {"actor": 0, "damage": 500, "first_cast_ms": 3000},
                {"actor": 1, "damage": 200, "first_cast_ms": None},
            ],
            "replay": {
                "frames": [
                    {"tick": 0, "actors": [
                        {"cell": 49, "hp": 600, "max_hp": 600, "shield": 0, "mana": 0, "mana_cap": 60},
                        {"cell": 24, "hp": 1200, "max_hp": 1200, "shield": 0, "mana": 0, "mana_cap": 0},
                    ]},
                    {"tick": 4, "actors": [
                        {"cell": 49, "hp": 600, "max_hp": 600, "shield": 0, "mana": 50, "mana_cap": 60},
                        {"cell": 24, "hp": 1000, "max_hp": 1200, "shield": 0, "mana": 0, "mana_cap": 0},
                    ]},
                    {"tick": 8, "actors": [
                        {"cell": 49, "hp": 600, "max_hp": 600, "shield": 0, "mana": 0, "mana_cap": 60},
                        {"cell": 24, "hp": 800, "max_hp": 1200, "shield": 0, "mana": 0, "mana_cap": 0},
                    ]},
                ],
                "casts": [], "hits": [], "movements": [],
            },
        }
        trace_2d = {
            "schema": "jcc-round-trace/1",
            "roster": [
                {"instance": 1, "side": "board", "opening_at": "D1", "star": 1, "hero": 1562},
                {"instance": 2, "side": "opponent", "opening_at": "A4", "star": 2, "hero": 1554},
            ],
            "frames": [
                {"at_ms": 1000, "kind": "regular", "units": [
                    {"instance": 1, "state": "observed", "uncertain": False, "cell": 50, "hp_pct": 100.0, "hp_source": "bar", "mana_pct": 85.0},
                    {"instance": 2, "state": "observed", "uncertain": False, "cell": 24, "hp_pct": 83.3, "hp_source": "bar", "mana_pct": 90.0},
                ]},
                {"at_ms": 2000, "kind": "regular", "units": [
                    {"instance": 1, "state": "observed", "uncertain": False, "cell": 50, "hp_pct": 100.0, "hp_source": "bar", "mana_pct": 0.0},
                    {"instance": 2, "state": "observed", "uncertain": False, "cell": 24, "hp_pct": 66.7, "hp_source": "bar", "mana_pct": 0.0},
                ]},
            ],
        }
        case = {
            "case_id": "synthetic-2d",
            "match_id": "m1",
            "split": "train",
            "actual": {"outcome": "board", "duration_ms": 5000, "units": [{"actor": 0, "damage": 500}], "trace_2d": trace_2d},
        }
        summary = fit_rules.summarize_case(case, [fake_report])
        self.assertGreater(summary["position_hex_mae"], 0.0)
        self.assertEqual(summary["position_mismatch_rate"], 0.5)
        # Actor 0 cast dropped in [1000, 2000] (midpoint 1500) vs engine 3000 -> 1500ms error; actor 1 has mana_cap=0 and is ignored.
        self.assertEqual(summary["first_cast_mae_ms"], 1500.0)
        loss_with_2d = fit_rules.composite_loss(summary)
        no_2d = dict(summary, position_hex_mae=None, first_cast_mae_ms=None)
        self.assertGreater(loss_with_2d, fit_rules.composite_loss(no_2d))


if __name__ == "__main__":
    unittest.main()
