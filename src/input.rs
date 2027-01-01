use crate::board::{Side, Tile, HALF};
use crate::catalog::{Reference, CATALOG};
use s19sim::{
    combat::{
        Augment, AugmentHistory, Band, Battle, Gear, GearEvent, InstrumentCoverage, Model,
        OpeningChoices, StatuePanel, StudyInputs,
    },
    profile::{KennenBlock, RuleGenome, Ruleset, Tuning},
    rng::Random,
    rules::{Piece, PVP, RULES},
    season::items::Holder,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[path = "choices.rs"]
pub(crate) mod choices;
#[path = "economy.rs"]
pub(crate) mod economy;
#[path = "history.rs"]
pub(crate) mod history;

fn is_zero_u8(v: &u8) -> bool {
    *v == 0
}
fn is_zero_u16(v: &u16) -> bool {
    *v == 0
}

pub const MODEL: Model = Model::Calibrated;
fn default_star() -> usize {
    2
}
fn default_round() -> String {
    "4-1".into()
}
fn default_rules() -> Ruleset {
    Ruleset::Jcc
}
fn default_width() -> u16 {
    1000
}
fn is_default_rule_genome(value: &Option<RuleGenome>) -> bool {
    value.is_none_or(|genome| genome == RuleGenome::default())
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    #[serde(default = "default_rules", alias = "version")]
    pub profile: Ruleset,
    #[serde(default)]
    pub seed: u32,
    #[serde(default = "default_round")]
    pub round: String,
    #[serde(default = "default_star")]
    pub star: usize,
    #[serde(default)]
    pub review: bool,
    #[serde(default = "default_width")]
    pub through_width_permille: u16,
    #[serde(default, skip_serializing_if = "is_default_rule_genome")]
    pub rule_genome: Option<RuleGenome>,
    #[serde(default, skip_serializing_if = "KennenBlock::is_standard")]
    pub kennen_block: KennenBlock,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collab: Option<u8>,
    pub board: Vec<Placement>,
    pub opponent: Vec<Placement>,
    #[serde(default)]
    pub augments: Vec<Augment>,
    #[serde(default, alias = "opponentAugments")]
    pub opponent_augments: Vec<Augment>,
    #[serde(default)]
    pub board_options: Options,
    #[serde(default)]
    pub opponent_options: Options,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Placement {
    pub hero: Reference,
    pub at: String,
    #[serde(default)]
    pub star: Option<usize>,
    #[serde(default)]
    pub items: Vec<Reference>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub timed_items: Vec<crate::timed::TimedItem>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub four_cost_bonus: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub running_wild: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history: Option<UnitHistoryInput>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Options {
    pub level: u8,
    pub instruments: Vec<String>,
    pub auto_instruments: bool,
    pub idol: Option<String>,
    pub copies: Vec<String>,
    pub spotlight: Option<String>,
    pub true_side: Option<Track>,
    pub first_bias: Option<Reference>,
    pub second_bias: Option<Reference>,
    pub big_solo: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gold: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guest_band: Option<Band>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mix: Option<[u8; 4]>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub band_rarities: Vec<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history: Option<SideHistoryInput>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Track {
    A,
    B,
}

/// Scope of a pre-battle condition defined in ADR-004.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConditionScope {
    Request,
    Side,
    Unit,
}

/// Semantics when an optional pre-battle field is omitted vs explicitly zero.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MissingPolicy {
    OptionalDefault,
    RejectWhenRequired,
    ExplicitZeroDiffers,
}

/// Compile-time metadata row for every public ADR-004 opening condition.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub struct InputContractField {
    pub path: &'static str,
    pub scope: ConditionScope,
    pub task: &'static str,
    pub missing: MissingPolicy,
    pub range: &'static str,
    pub prerequisite: &'static str,
}

/// Typed side-level history contract wired into `Options.history` (IN-02).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct SideHistoryInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pvp_rounds: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interest: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lost_health: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub executions: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gifts: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bling: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub idol_takedowns: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shared_trait: Option<Reference>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lightning_kills: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fan_stars: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub heat: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub roll_health: Option<u16>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub solo_leveling: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub extra_spots: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub statue_panel: Option<StatuePanel>,
}

/// Typed per-unit consumable boosts contract wired into `Placement.history.boosts` (IN-02).
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(default, deny_unknown_fields)]
pub struct UnitBoostsInput {
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub armor_mr: u16,
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub attack_speed: u16,
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub regen: u16,
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub ap: u16,
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub ad: u16,
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub health: u16,
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub health_pct: u16,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub contract: bool,
}
impl UnitBoostsInput {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// Typed per-unit pre-battle counter contract wired into `Placement.history` (IN-02).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub struct UnitHistoryInput {
    #[serde(skip_serializing_if = "is_zero_u8")]
    pub fights: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hats: Option<u16>,
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub cap_takedowns: u16,
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub blade_takedowns: u16,
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub heart_intervals: u16,
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub cooking_grants: u16,
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub ribbon_kills: u16,
    #[serde(skip_serializing_if = "is_zero_u16")]
    pub sword_takedowns: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spent_beats: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fame: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quest_gold: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub boosts: Option<UnitBoostsInput>,
}
impl UnitHistoryInput {
    pub fn is_empty(&self) -> bool {
        self.fights == 0
            && self.hats.is_none()
            && self.cap_takedowns == 0
            && self.blade_takedowns == 0
            && self.heart_intervals == 0
            && self.cooking_grants == 0
            && self.ribbon_kills == 0
            && self.sword_takedowns == 0
            && self.spent_beats.is_none()
            && self.fame.is_none()
            && self.quest_gold.is_none()
            && self.boosts.as_ref().is_none_or(UnitBoostsInput::is_empty)
    }
}

/// Complete ADR-004 opening condition registry covering IN-02, IN-03 and IN-04.
pub const OPENING_CONDITION_CONTRACT: &[InputContractField] = &[
    InputContractField {
        path: "collab",
        scope: ConditionScope::Request,
        task: "IN-04",
        missing: MissingPolicy::ExplicitZeroDiffers,
        range: "0..=39",
        prerequisite: "both sides share lobby collaboration",
    },
    InputContractField {
        path: "options.gold",
        scope: ConditionScope::Side,
        task: "IN-03",
        missing: MissingPolicy::ExplicitZeroDiffers,
        range: "0..=1000 (combat cap 30)",
        prerequisite: "Gambler's Blade holder uses capped gold",
    },
    InputContractField {
        path: "options.guest_band",
        scope: ConditionScope::Side,
        task: "IN-04",
        missing: MissingPolicy::OptionalDefault,
        range: "ionic_spark|pentakill|heartsteel|true_damage|kda",
        prerequisite: "exactly one Sona on side",
    },
    InputContractField {
        path: "options.mix",
        scope: ConditionScope::Side,
        task: "IN-04",
        missing: MissingPolicy::ExplicitZeroDiffers,
        range: "[0..=10; 4], sum <= 10/16/18",
        prerequisite: "at least two distinct Illbeats members",
    },
    InputContractField {
        path: "options.band_rarities",
        scope: ConditionScope::Side,
        task: "IN-04",
        missing: MissingPolicy::OptionalDefault,
        range: "distinct 1..=5",
        prerequisite: "Malzahar Composer shop rarities",
    },
    InputContractField {
        path: "options.history.pvp_rounds",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::RejectWhenRequired,
        range: "u8",
        prerequisite: "early_learnings",
    },
    InputContractField {
        path: "options.history.interest",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::RejectWhenRequired,
        range: "0..=1000",
        prerequisite: "investment_strategy|investment_strategy_ii",
    },
    InputContractField {
        path: "options.history.lost_health",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::RejectWhenRequired,
        range: "0..=1000",
        prerequisite: "comeback_story",
    },
    InputContractField {
        path: "options.history.executions",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::RejectWhenRequired,
        range: "0..=1000",
        prerequisite: "gathering_storm",
    },
    InputContractField {
        path: "options.history.gifts",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::RejectWhenRequired,
        range: "u16",
        prerequisite: "forever_burning_brighter",
    },
    InputContractField {
        path: "options.history.bling",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::RejectWhenRequired,
        range: "u16",
        prerequisite: "pain_into_passion on A side",
    },
    InputContractField {
        path: "options.history.idol_takedowns",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::RejectWhenRequired,
        range: "0..=2000",
        prerequisite: "deathbringer",
    },
    InputContractField {
        path: "options.history.shared_trait",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::RejectWhenRequired,
        range: "regular trait group 0..27",
        prerequisite: "we_stick_together",
    },
    InputContractField {
        path: "options.history.lightning_kills",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::OptionalDefault,
        range: "0..=1000",
        prerequisite: "hes_electric",
    },
    InputContractField {
        path: "options.history.fan_stars",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::ExplicitZeroDiffers,
        range: "0..=94",
        prerequisite: "Seraphine deployed",
    },
    InputContractField {
        path: "options.history.heat",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::OptionalDefault,
        range: "0..=10000",
        prerequisite: "Kobuko deployed",
    },
    InputContractField {
        path: "options.history.roll_health",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::OptionalDefault,
        range: "160|250|410",
        prerequisite: "calibrated",
    },
    InputContractField {
        path: "options.history.solo_leveling",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::OptionalDefault,
        range: "bool",
        prerequisite: "single non-Baron unit",
    },
    InputContractField {
        path: "options.history.extra_spots",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::OptionalDefault,
        range: "0..=2 distinct occupied tiles",
        prerequisite: "stakeholder_management|stakeholder_management_plus",
    },
    InputContractField {
        path: "options.history.statue_panel",
        scope: ConditionScope::Side,
        task: "IN-02",
        missing: MissingPolicy::OptionalDefault,
        range: "hp 1..=500000, def 0..=1000",
        prerequisite: "immortalized_in_theater",
    },
    InputContractField {
        path: "unit.four_cost_bonus",
        scope: ConditionScope::Unit,
        task: "IN-02",
        missing: MissingPolicy::OptionalDefault,
        range: "bool (max 1 per side)",
        prerequisite: "fourcing + cost-4 unit",
    },
    InputContractField {
        path: "unit.running_wild",
        scope: ConditionScope::Unit,
        task: "IN-02",
        missing: MissingPolicy::OptionalDefault,
        range: "bool (max 2 per side)",
        prerequisite: "running_wild + equipped K/DA unit",
    },
    InputContractField {
        path: "unit.history",
        scope: ConditionScope::Unit,
        task: "IN-02",
        missing: MissingPolicy::OptionalDefault,
        range: "per-instance prior counters",
        prerequisite: "unit/augment/item specific",
    },
];

#[derive(Debug, Clone, Serialize)]
pub struct Member {
    pub actor: usize,
    pub side: Side,
    pub id: u32,
    pub key: usize,
    pub name: &'static str,
    pub star: usize,
    pub at: String,
    pub cell: usize,
    pub items: Vec<u32>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub timed_items: Vec<crate::timed::ScheduledItem>,
}
#[derive(Debug, Serialize)]
pub struct TraitCount {
    pub id: u32,
    pub name: &'static str,
    pub count: usize,
    pub tier: usize,
    pub count_by_stars: bool,
    pub engine_group: Option<usize>,
}

#[derive(Clone, Eq, PartialEq, Ord, PartialOrd)]
pub(crate) struct CanonicalOptions {
    level: u8,
    idol: Option<i32>,
    copies: Vec<i32>,
    spotlight: Option<i32>,
    true_side: Option<bool>,
    first_bias: Option<usize>,
    second_bias: Option<usize>,
    big_solo: bool,
    effective_gold: u8,
    guest_band: Option<u8>,
    effective_mix: [u8; 4],
    effective_band_rarities: usize,
    history: history::CanonicalHistory,
}

pub(crate) struct Team {
    pub pieces: Vec<Piece>,
    pub gear: Vec<Vec<Gear>>,
    gear_events: Vec<GearEvent>,
    pub choices: OpeningChoices,
    pub resolved_choices: choices::ResolvedChoices,
    pub economy: economy::SideEconomy,
    pub history: Option<AugmentHistory>,
    pub has_user_history: bool,
    pub unit_histories: Vec<history::CanonicalUnitHistory>,
    pub any_cappa_hats_omitted: bool,
    pub instruments: InstrumentCoverage,
    pub instrument_cells: Vec<i32>,
    pub canonical_options: CanonicalOptions,
    pub members: Vec<Member>,
    pub traits: Vec<TraitCount>,
}
pub struct Prepared {
    pub(crate) gear_events: Vec<GearEvent>,
    pub(crate) teams: [Team; 2],
    pub(crate) stage: usize,
    pub(crate) tuning: Tuning,
    pub(crate) request: Request,
}

fn validate_round(s: &str) -> Result<usize, String> {
    let (a, b) = s.split_once('-').ok_or("回合请使用 4-1 这样的格式")?;
    let stage = a.parse::<usize>().map_err(|_| "阶段必须为 2 至 8")?;
    if !(2..=8).contains(&stage)
        || a != stage.to_string()
        || !matches!(b, "1" | "2" | "3" | "5" | "6")
    {
        return Err(format!("不支持的玩家对战回合 {s:?}"));
    }
    Ok(stage)
}

fn check_star(n: usize) -> Result<(), String> {
    if !(1..=3).contains(&n) {
        return Err("当前图鉴适配范围为一至三星".into());
    }
    Ok(())
}

fn tiles(v: &[String]) -> Result<Vec<i32>, String> {
    v.iter().map(|s| Tile::parse(s).map(Tile::local)).collect()
}

impl Team {
    fn new(
        side: Side,
        placements: &[Placement],
        opts: &Options,
        collab: Option<u8>,
        base: usize,
        star: usize,
    ) -> Result<Self, String> {
        if placements.is_empty() || placements.len() > HALF {
            return Err(format!("每方应有 1 至 {HALF} 枚棋子"));
        }
        let mut cells = BTreeSet::new();
        let mut members = vec![];
        let mut pieces = vec![];
        let mut gear = vec![];
        let mut gear_events = vec![];
        let mut groups: BTreeMap<u32, BTreeMap<usize, usize>> = BTreeMap::new();
        for (n, v) in placements.iter().enumerate() {
            let at = Tile::parse(&v.at)?;
            if !cells.insert(at.local()) {
                return Err(format!("站位 {} 重复", at.label()));
            }
            let h = CATALOG.hero(&v.hero)?;
            let rank = v.star.unwrap_or(star);
            check_star(rank)?;
            let mut ids = vec![];
            let mut loadout: Vec<Gear> = vec![];
            let mut traits = h.traits.clone();
            if v.items.len() > 3 {
                return Err(format!("{} 装备超过三件", h.name));
            }
            for r in &v.items {
                let item = CATALOG.item(r)?;
                if matches!(item.tag, Gear::Thief | Gear::RadiantThief) && v.items.len() > 1 {
                    return Err(format!(
                        "{} 的 {} 占用全部三个装备格，不能与其他装备同装",
                        h.name, item.name
                    ));
                }
                if item.tag == Gear::Horn && h.key != 34 {
                    return Err(format!("{} 只能由巴德携带", item.name));
                }
                if item.tag == Gear::ScrollOfTheBeast && !RULES.units[h.key].has(26) {
                    return Err(format!("{} 只能由国风棋子携带", item.name));
                }
                if loadout
                    .iter()
                    .any(|&g| item.tag.conflicts(g) || (item.tag.component() && g.component()))
                {
                    return Err(format!(
                        "{} 的装备 {} 与已有装备冲突，或需要先合成",
                        h.name, item.name
                    ));
                }
                if let Some(id) = item.trait_id {
                    if traits.contains(&id)
                        || item.tag.group().is_some_and(|g| RULES.units[h.key].has(g))
                    {
                        return Err(format!("{} 已有 {} 对应的羁绊", h.name, item.name));
                    }
                    traits.push(id);
                }
                ids.push(item.id);
                loadout.push(item.tag);
            }
            for trait_id in traits {
                let level = groups
                    .entry(trait_id)
                    .or_default()
                    .entry(h.key)
                    .or_default();
                *level = (*level).max(rank);
            }
            members.push(Member {
                actor: base + n,
                side,
                id: h.id,
                key: h.key,
                name: &h.name,
                star: rank,
                at: at.label(),
                cell: at.global(side),
                items: ids,
                timed_items: crate::timed::prepare(
                    &v.timed_items,
                    base + n,
                    h,
                    &loadout,
                    &mut gear_events,
                )
                .map_err(|e| format!("{} {} – {e}", h.name, at.label()))?,
            });
            pieces.push(Piece(h.key, rank, at.local(), vec![]));
            gear.push(loadout);
        }
        if opts.auto_instruments && !opts.instruments.is_empty() {
            return Err("不能同时指定乐器位置和自动放置".into());
        }
        let resolved_choices = choices::build(&pieces, &gear, opts, collab, &mut cells)?;
        let instrument_cells = if opts.auto_instruments {
            let reserved = resolved_choices
                .copies
                .iter()
                .chain(resolved_choices.idol.iter())
                .fold(0u32, |mask, &cell| mask | (1u32 << cell));
            s19sim::season::suggested_instruments_avoiding(&pieces, &gear, reserved)
        } else {
            tiles(&opts.instruments)?
        };
        let instruments = InstrumentCoverage::with_gear(&pieces, &instrument_cells, &gear)?;
        for &cell in &instrument_cells {
            if !cells.insert(cell) {
                return Err("棋子、乐器、雕像或分身位置重叠".into());
            }
        }
        choices::apply_preview_membership(&mut groups, &pieces, &resolved_choices);
        let traits: Vec<TraitCount> = CATALOG
            .traits
            .iter()
            .filter_map(|t| {
                let owners = groups.get(&t.id)?;
                let count_by_stars = t.id == 507;
                let count = if count_by_stars {
                    owners.values().sum()
                } else {
                    owners.len()
                };
                let tier = t
                    .thresholds
                    .iter()
                    .copied()
                    .filter(|&v| v <= count)
                    .max()
                    .unwrap_or(0);
                Some(TraitCount {
                    id: t.id,
                    name: &t.name,
                    count,
                    tier,
                    count_by_stars,
                    engine_group: t.group,
                })
            })
            .collect();
        let economy = economy::SideEconomy::build(opts.gold, pieces.len(), &gear)?;
        let choices = resolved_choices.opening;
        let illbeats_count = traits
            .iter()
            .find(|t| t.id == choices::ILLBEATS_TRAIT_ID)
            .map_or(0, |t| t.count);
        let canonical_options = CanonicalOptions {
            level: opts.level,
            idol: resolved_choices.idol,
            copies: resolved_choices.copies.clone(),
            spotlight: resolved_choices.spotlight,
            true_side: resolved_choices.true_side,
            first_bias: resolved_choices.first_bias,
            second_bias: resolved_choices.second_bias,
            big_solo: opts.big_solo,
            effective_gold: if economy.has_gambler {
                economy.capped_gold
            } else {
                0
            },
            guest_band: resolved_choices.guest_band_group(),
            effective_mix: resolved_choices.effective_mix(illbeats_count),
            effective_band_rarities: resolved_choices.effective_band_rarities(),
            history: history::CanonicalHistory::default(),
        };
        let unit_histories = placements
            .iter()
            .map(history::CanonicalUnitHistory::from_placement)
            .collect();

        Ok(Self {
            pieces,
            gear,
            gear_events,
            members,
            choices,
            resolved_choices,
            economy,
            history: None,
            has_user_history: false,
            unit_histories,
            any_cappa_hats_omitted: false,
            traits,
            instruments,
            instrument_cells,
            canonical_options,
        })
    }
}

/// Editing a draft may leave one side empty. No placeholder unit is inserted
/// and incomplete drafts can never be passed to the combat model.
#[derive(Debug, Serialize, Default)]
pub struct DraftSide {
    pub members: Vec<Member>,
    pub traits: Vec<TraitCount>,
    pub instruments: Vec<i32>,
}

impl Request {
    fn stage(&self) -> Result<usize, String> {
        check_star(self.star)?;
        if self.profile != Ruleset::Jcc && !self.kennen_block.is_standard() {
            return Err("凯南格挡实验只适用于国服规则，请关闭实验或改用 jcc-19.4".into());
        }
        if !(250..=3000).contains(&self.through_width_permille) {
            return Err("through_width_permille 的实验范围为 250 至 3000".into());
        }
        if let Some(genome) = self.rule_genome {
            if self.profile != Ruleset::Jcc {
                return Err("rule_genome 仅适用于 jcc-19.4，TFT 路径保持不变".into());
            }
            genome.validate()?;
        }
        choices::validate_collab(self.collab)?;
        validate_round(&self.round)
    }
    fn team(&self, side: Side) -> Result<Team, String> {
        let (label, opts_path, units, options, base, tags) = match side {
            Side::Board => (
                "board",
                "board_options",
                &self.board,
                &self.board_options,
                0,
                &self.augments,
            ),
            Side::Opponent => (
                "opponent",
                "opponent_options",
                &self.opponent,
                &self.opponent_options,
                self.board.len(),
                &self.opponent_augments,
            ),
        };
        let mut t = Team::new(side, units, options, self.collab, base, self.star)
            .map_err(|e| format!("{label} – {e}"))?;
        if tags.len() > 3 || tags.iter().collect::<BTreeSet<_>>().len() != tags.len() {
            return Err(format!("{label} 的强化不可重复且至多三个"));
        }
        let validation_gear: Vec<Vec<Gear>> = t
            .gear
            .iter()
            .map(|g| match g.as_slice() {
                [tag @ (Gear::Thief | Gear::RadiantThief)] => vec![*tag, *tag, *tag],
                _ => g.clone(),
            })
            .collect();
        Augment::validate_forms(
            &t.pieces,
            &validation_gear,
            tags,
            MODEL,
            t.choices.has_idol(),
        )
        .map_err(|e| format!("{label} – {e}"))?;
        let built = history::build(
            opts_path,
            units,
            &t.pieces,
            &validation_gear,
            tags,
            t.choices,
            matches!(options.true_side, Some(Track::B)),
            options.history.as_ref(),
        )
        .map_err(|e| format!("{label} – {e}"))?;
        t.has_user_history = built.raw.is_some();
        t.history = built.raw;
        t.canonical_options.history = built.canonical;
        t.any_cappa_hats_omitted = built.any_cappa_hats_omitted;
        choices::apply_mix_to_history(
            &mut t.history,
            options.mix,
            &t.pieces,
            &validation_gear,
            tags,
            t.choices,
        )
        .map_err(|e| format!("{label} – {e}"))?;
        Ok(t)
    }
    pub fn preview(&self) -> Result<[DraftSide; 2], String> {
        self.stage()?;
        let inspect = |side, empty| -> Result<DraftSide, String> {
            if empty {
                return Ok(DraftSide::default());
            }
            let t = self.team(side)?;
            Ok(DraftSide {
                members: t.members,
                traits: t.traits,
                instruments: t.instrument_cells,
            })
        };
        Ok([
            inspect(Side::Board, self.board.is_empty())?,
            inspect(Side::Opponent, self.opponent.is_empty())?,
        ])
    }

    pub fn prepare(&self) -> Result<Prepared, String> {
        let stage = self.stage()?;
        let mut board = self.team(Side::Board)?;
        let mut opponent = self.team(Side::Opponent)?;
        let mut gear_events = std::mem::take(&mut board.gear_events);
        gear_events.append(&mut opponent.gear_events);
        Ok(Prepared {
            gear_events,
            teams: [board, opponent],
            stage,
            request: self.clone(),
            tuning: Tuning {
                ruleset: self.profile,
                kennen_block: self.kennen_block,
                through_width_permille: self
                    .rule_genome
                    .map_or(self.through_width_permille, |g| g.through_width_permille),
                rule_genome: self.rule_genome,
            },
        })
    }

    pub fn swap_sides(&mut self) {
        std::mem::swap(&mut self.augments, &mut self.opponent_augments);
        std::mem::swap(&mut self.board, &mut self.opponent);
        std::mem::swap(&mut self.board_options, &mut self.opponent_options);
    }
}

impl Prepared {
    pub(crate) fn battle(&self) -> Battle<'_> {
        Battle {
            left: &self.teams[0].pieces,
            right: &self.teams[1].pieces,
            stage: self.stage,
            perks: [&[], &[]],
            scale: 100,
            loss: PVP[self.stage],
        }
    }
    pub(crate) fn inputs(&self) -> StudyInputs<'_> {
        StudyInputs {
            gear: [&self.teams[0].gear, &self.teams[1].gear],
            instruments: self.teams.each_ref().map(|t| t.instruments),
            choices: self.teams.each_ref().map(|t| t.choices),
            history: self.teams.each_ref().map(|t| t.history.as_ref()),
            gambler_gold: [
                &self.teams[0].economy.per_unit,
                &self.teams[1].economy.per_unit,
            ],
            tuning: self.tuning,
            gear_events: &self.gear_events,
            augments: [&self.request.augments, &self.request.opponent_augments],
        }
    }
    // Key the item stream by the roster. A move can also move auto-placed
    // instruments, so neither coordinates nor derived coverage may enter it.
    fn gear_signature(&self, side: usize) -> impl Ord {
        let team = &self.teams[side];
        let mut units: Vec<_> = team
            .pieces
            .iter()
            .zip(&team.gear)
            .zip(&team.unit_histories)
            .map(|((p, g), uh)| (p.0, p.1, g.clone(), uh.clone()))
            .collect();
        units.sort_unstable();
        let mut augs = if side == 0 {
            self.request.augments.clone()
        } else {
            self.request.opponent_augments.clone()
        };
        augs.sort_unstable();
        (units, augs, team.canonical_options.clone())
    }
    pub(crate) fn with_inputs<T>(&self, seed: u32, f: impl FnOnce(StudyInputs<'_>) -> T) -> T {
        let has_thief = self.teams.iter().any(|t| {
            t.gear
                .iter()
                .any(|g| matches!(g.as_slice(), [Gear::Thief | Gear::RadiantThief]))
        });
        if !has_thief {
            return f(self.inputs());
        }
        let order = self.gear_signature(0).cmp(&self.gear_signature(1));
        let expanded: [Vec<Vec<Gear>>; 2] = std::array::from_fn(|side| {
            // Equal rosters use matched rolls. Distinct rosters retain their
            // streams when swapping sides. Duplicate holders use input order.
            let canon_side = if side == 0 {
                order.is_gt()
            } else {
                order.is_lt()
            };
            let mut duplicates = std::collections::BTreeMap::new();
            self.teams[side]
                .pieces
                .iter()
                .zip(&self.teams[side].gear)
                .map(|(p, g)| match g.as_slice() {
                    [tag @ (Gear::Thief | Gear::RadiantThief)] => {
                        let id = if *tag == Gear::Thief { 40 } else { 130 };
                        let ordinal = duplicates.entry((p.0, p.1, id)).or_insert(0);
                        let mut rng = Random::seed(&[
                            seed,
                            0x5448_4945,
                            u32::from(canon_side),
                            p.0 as u32,
                            p.1 as u32,
                            id as u32,
                            *ordinal,
                        ]);
                        *ordinal += 1;
                        Holder {
                            items: vec![id],
                            ..Default::default()
                        }
                        .loadout(&mut rng)
                    }
                    _ => g.clone(),
                })
                .collect()
        });
        f(StudyInputs {
            gear: [&expanded[0], &expanded[1]],
            instruments: self.teams.each_ref().map(|t| t.instruments),
            choices: self.teams.each_ref().map(|t| t.choices),
            history: self.teams.each_ref().map(|t| t.history.as_ref()),
            gambler_gold: [
                &self.teams[0].economy.per_unit,
                &self.teams[1].economy.per_unit,
            ],
            tuning: self.tuning,
            gear_events: &self.gear_events,
            augments: [&self.request.augments, &self.request.opponent_augments],
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn opening_condition_contract_has_unique_paths_and_covers_all_gaps() {
        let paths: BTreeSet<_> = OPENING_CONDITION_CONTRACT.iter().map(|f| f.path).collect();
        assert_eq!(paths.len(), OPENING_CONDITION_CONTRACT.len());
        for required in [
            "collab",
            "options.gold",
            "options.guest_band",
            "options.mix",
            "options.history.pvp_rounds",
            "options.history.interest",
            "options.history.lost_health",
            "options.history.executions",
            "options.history.gifts",
            "options.history.bling",
            "options.history.idol_takedowns",
            "options.history.shared_trait",
            "unit.four_cost_bonus",
            "unit.running_wild",
            "unit.history",
        ] {
            assert!(
                paths.contains(required),
                "missing contract entry {required}"
            );
        }
        let strict_required = OPENING_CONDITION_CONTRACT
            .iter()
            .filter(|f| f.missing == MissingPolicy::RejectWhenRequired)
            .count();
        assert_eq!(strict_required, 8);
    }

    #[test]
    fn contract_structs_distinguish_omitted_from_explicit_zero_and_deny_unknowns() {
        let empty: SideHistoryInput = serde_json::from_str("{}").unwrap();
        let zero: SideHistoryInput =
            serde_json::from_str(r#"{"interest":0,"fan_stars":0}"#).unwrap();
        assert_eq!(empty.interest, None);
        assert_eq!(zero.interest, Some(0));
        assert_eq!(zero.fan_stars, Some(0));
        assert!(serde_json::from_str::<SideHistoryInput>(r#"{"unknown":1}"#).is_err());

        let unit_empty: UnitHistoryInput = serde_json::from_str("{}").unwrap();
        let unit_zero: UnitHistoryInput =
            serde_json::from_str(r#"{"hats":0,"spent_beats":0}"#).unwrap();
        assert_eq!(unit_empty.hats, None);
        assert_eq!(unit_zero.hats, Some(0));
        assert_eq!(unit_zero.spent_beats, Some(0));
        assert!(serde_json::from_str::<UnitHistoryInput>(r#"{"colors":["red"]}"#).is_err());
    }

    #[test]
    fn unknown_fields_are_rejected_and_legacy_examples_remain_valid() {
        let base: serde_json::Value =
            serde_json::from_str(include_str!("../examples/duel.json")).unwrap();
        for patch in [
            json!({"unknown_top": 1}),
            json!({"board_options": {"unknown_opt": 1}}),
            json!({"opponent_options": {"unknown_opt": 1}}),
            json!({"board": [{"hero": "亚索", "at": "A4", "unknown_unit": true}]}),
        ] {
            let mut body = base.clone();
            for (k, v) in patch.as_object().unwrap() {
                body[k] = v.clone();
            }
            assert!(
                serde_json::from_value::<Request>(body).is_err(),
                "unknown field must be rejected: {patch}"
            );
        }
        for sample in [
            include_str!("../examples/duel.json"),
            include_str!("../examples/line.json"),
            include_str!("../examples/2v2.json"),
            include_str!("../examples/8v8.json"),
            include_str!("../examples/8v8-bare.json"),
            include_str!("../examples/8v8-jhin.json"),
        ] {
            let r: Request = serde_json::from_str(sample).unwrap();
            r.prepare().unwrap();
        }
    }
}
