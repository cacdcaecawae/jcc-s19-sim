use super::*;
use crate::input::MODEL;
use crate::report::STEP_MS;
use s19sim::rng::Random;
use sha2::{Digest, Sha256};

/// Upstream c2856c4 `measure calibrated docs/突刺占位.json` produced 48 JSONL rows.
#[test]
fn full_transcript_still_matches_all_48_original_battles() {
    let mut bytes = Vec::new();
    let mut r: Request = serde_json::from_str(include_str!("../examples/duel.json")).unwrap();
    r.profile = Ruleset::Tft;
    let blocker: Placement = serde_json::from_str(r#"{"hero":"阿狸","at":"A5"}"#).unwrap();
    for (i, dest) in [23, 32, 31].into_iter().enumerate() {
        if i == 1 {
            r.opponent.push(blocker.clone());
        }
        if i == 2 {
            r.board.push(blocker.clone());
        }
        let prepared = r.prepare().unwrap();
        for seed in 0..16 {
            let (run, log) =
                prepared
                    .battle()
                    .measure(&mut Random::seed(&[seed]), MODEL, prepared.inputs());
            let mv = log
                .movements
                .iter()
                .find(|m| m.actor == 0 && m.kind == s19sim::combat::MovementKind::Sweep)
                .unwrap();
            assert_eq!((mv.tick, mv.from, mv.to), (12, 31, dest));
            let hits = log.contacts.iter().map(|h| h.compact()).collect::<Vec<_>>();
            serde_json::to_writer(
                &mut bytes,
                &(run.signed, run.ticks, &run.frames, &log.casts, hits),
            )
            .unwrap();
            bytes.push(b'\n');
        }
    }
    assert_eq!(
        format!("{:x}", Sha256::digest(&bytes)),
        "1597c0b4222f45080ddc27cc049e9b0e68c4ad5d80cb81c28a7a4e71c3aaa1e9"
    );
}
#[test]
fn replays_fast_path_and_all_damage_agree() {
    for data in [
        include_str!("../examples/duel.json"),
        include_str!("../examples/2v2.json"),
        include_str!("../examples/8v8.json"),
        include_str!("../examples/8v8-bare.json"),
    ] {
        let mut request: Request = serde_json::from_str(data).unwrap();
        for variant in [Ruleset::Jcc, Ruleset::Tft] {
            request.profile = variant;
            let plan = request.prepare().unwrap();
            for seed in [0, 1, 42] {
                let quick = plan.fast(seed);
                let full = plan.simulate(seed, true).unwrap();
                let simple = plan.simulate(seed, false).unwrap();
                assert_eq!(full.scores, simple.scores);
                let replay = full.replay.unwrap();
                assert_eq!(replay.frames.len(), (quick.ticks + 1) as usize);
                assert_eq!(full.duration_ms, quick.ticks * STEP_MS);
                assert_eq!(full.outcome, report::outcome(&quick));
                assert_eq!(full.scores.len(), quick.summary.len());
                for score in &full.scores {
                    let idx = score.actor;
                    let last = &replay.frames.last().unwrap().actors[idx];
                    assert_eq!((last.hp, last.hp_damage), quick.summary[idx]);
                    assert_eq!(score.shield_damage, i64::from(quick.shield_damage[idx]));
                }
            }
        }
    }
}

#[test]
fn mixed_teams_obey_occupancy_timeline_and_damage_invariants() {
    use crate::catalog::{Reference, CATALOG};
    let mut roster: Request = serde_json::from_str(include_str!("../examples/8v8.json")).unwrap();
    let mut summons = 0;
    for seed in 0..128u32 {
        let mut rng = Random::seed(&[seed, 2026]);
        let mut keys = (0..94).collect::<Vec<_>>();
        rng.shuffle(&mut keys);
        let mut grid = (28..56).collect::<Vec<_>>();
        for side in [&mut roster.board, &mut roster.opponent] {
            rng.shuffle(&mut grid);
            for (p, &cell) in side.iter_mut().zip(&grid) {
                let h = &CATALOG.heroes[keys.pop().unwrap()];
                p.hero = Reference::Id(h.id);
                p.at = board::Tile::from_global(cell).unwrap().1.label();
                p.star = Some(1 + rng.below(3));
                p.items = vec![Reference::Id(
                    [2001, 2038, 2010, 2028, 2040, 2019, 2004, 2003][rng.below(8)],
                )];
            }
        }
        let p = roster.prepare().unwrap();
        let data = p
            .simulate(seed, true)
            .unwrap_or_else(|e| panic!("seed {seed}: {e}"));
        let quick = p.fast(seed);
        let log = data.replay.unwrap();
        summons += data.summons.len();
        assert_eq!(data.outcome, report::outcome(&quick));
        assert_eq!(data.opening.request.seed, seed);
        assert_eq!(log.frames.len(), (quick.ticks + 1) as usize);
        let n = data.scores.len();
        assert_eq!(n, quick.summary.len());
        for f in &log.frames {
            let mut occupied = 0u64;
            assert_eq!(f.actors.len(), n);
            for a in &f.actors {
                assert!(a.target.is_none_or(|t| t < n));
                assert!(a.hp >= 0 && a.shield >= 0 && a.cell < board::CELLS);
                if a.hp > 0 {
                    assert_eq!(
                        occupied & (1u64 << a.cell),
                        0,
                        "seed {seed}, step {}, cell {}",
                        f.tick,
                        a.cell
                    );
                    occupied |= 1u64 << a.cell;
                }
            }
        }
        for m in &log.movements {
            assert!(
                m.tick >= 0 && m.tick <= quick.ticks && m.actor < n && m.from < 56 && m.to < 56
            );
        }
        for h in &log.hits {
            let hit = &h.contact;
            assert!(
                hit.launched <= hit.tick
                    && hit.tick <= quick.ticks
                    && hit.source < n
                    && hit.target < n
            );
        }
        for score in data.scores {
            let i = score.actor;
            assert_eq!((score.hp, score.hp_damage as i32), quick.summary[i]);
            assert_eq!(score.shield_damage, i64::from(quick.shield_damage[i]));
        }
    }
    assert!(summons > 0);
}

/// Four loadouts, both seat orders, 48 seeds per order. Recorded with upstream's sample command.
#[test]
fn original_eight_by_eight_aggregates_have_not_drifted() {
    let original = [
        (48, 5621, 515),
        (48, 4857, 591),
        (38, 5711, 284),
        (48, 4845, 560),
    ];
    for (mask, (wins, total_ticks, signed_sum)) in original.into_iter().enumerate() {
        let mut r: Request = serde_json::from_str(include_str!("../examples/8v8.json")).unwrap();
        r.profile = Ruleset::Tft;
        if mask & 1 == 0 {
            r.board[7].items.clear();
        }
        if mask & 2 == 0 {
            r.opponent[7].items.clear();
        }
        for sign in [1, -1] {
            if sign < 0 {
                r.swap_sides();
            }
            let p = r.prepare().unwrap();
            let mut got = (0, 0, 0, 0);
            for seed in 0..48 {
                let run = p.fast(seed);
                got.0 += i32::from(sign * run.signed > 0);
                got.1 += run.ticks;
                got.2 += sign * run.signed;
                got.3 += i32::from(run.signed == 0);
            }
            assert_eq!(
                got,
                (wins, total_ticks, signed_sum, 0),
                "mask {mask}, sign {sign}"
            );
        }
    }
}

#[test]
fn a_move_cannot_reroll_thief_or_change_the_opposing_loadout() {
    let mut r: Request = serde_json::from_str(
        r#"{"board":[
        {"hero":"亚索","at":"A1","items":["秘法手套"]},
        {"hero":"亚索","at":"A2","items":["秘法手套"]}],
        "opponent":[{"hero":"布隆","at":"A4","items":["光明版秘法手套"]}]}"#,
    )
    .unwrap();
    let loadouts = |r: &Request, seed| {
        r.prepare()
            .unwrap()
            .with_inputs(seed, |inputs| inputs.gear.map(|g| g.to_vec()))
    };
    let old = r.clone();
    r.board[0].at = "D7".into();
    for seed in 0..8 {
        let rolls = loadouts(&r, seed);
        assert_eq!(loadouts(&old, seed), rolls);
        let mut swapped = r.clone();
        swapped.swap_sides();
        let mut reverse = loadouts(&swapped, seed);
        reverse.swap(0, 1);
        assert_eq!(reverse, rolls);
    }
    assert!((1..8).any(|seed| loadouts(&r, seed) != loadouts(&r, 0)));
}

#[test]
fn rule_genome_default_is_byte_identical_and_each_generic_gene_is_live() {
    fn report(request: &Request) -> serde_json::Value {
        serde_json::to_value(request.prepare().unwrap().simulate(0, true).unwrap()).unwrap()
    }
    let base: Request = serde_json::from_str(include_str!("../examples/8v8.json")).unwrap();
    let baseline = report(&base);
    let mut defaulted = base.clone();
    defaulted.rule_genome = Some(RuleGenome::default());
    assert_eq!(baseline, report(&defaulted));

    let variants = [
        (
            "opening charge",
            RuleGenome {
                opening_charge_permille: 900,
                ..Default::default()
            },
        ),
        (
            "opening move",
            RuleGenome {
                opening_move_delay_ticks: 2,
                ..Default::default()
            },
        ),
        (
            "tie break",
            RuleGenome {
                tie_break_mode: TieBreakMode::Slot,
                ..Default::default()
            },
        ),
        (
            "cast lock",
            RuleGenome {
                cast_lock_extra_ticks: 2,
                ..Default::default()
            },
        ),
        (
            "damage mana",
            RuleGenome {
                damage_mana_permille: 700,
                ..Default::default()
            },
        ),
        (
            "flat block",
            RuleGenome {
                flat_block_mode: FlatBlockMode::Expanded,
                ..Default::default()
            },
        ),
        (
            "through width",
            RuleGenome {
                through_width_permille: 1500,
                ..Default::default()
            },
        ),
        (
            "shield timing",
            RuleGenome {
                shield_timing_mode: ShieldTimingMode::EndOfTick,
                ..Default::default()
            },
        ),
    ];
    for (label, genome) in variants {
        let mut candidate = base.clone();
        candidate.rule_genome = Some(genome);
        assert_ne!(
            baseline,
            report(&candidate),
            "{label} genome did not affect the calibrated replay"
        );
    }

    let mut tft = base;
    tft.profile = Ruleset::Tft;
    let tft_baseline = report(&tft);
    let mut tft_genome = tft.clone();
    tft_genome.rule_genome = None;
    assert_eq!(tft_baseline, report(&tft_genome));
    assert!(tft.rule_genome.is_none());
    tft_genome.rule_genome = Some(RuleGenome::default());
    assert!(
        tft_genome.prepare().is_err(),
        "TFT must reject RuleGenome instead of applying it"
    );
}
