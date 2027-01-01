//! Per-battle numerical changes for jcc-s19-sim. The upstream tables stay immutable.
use crate::rules::{Stats, RULES};
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub enum Ruleset {
    #[default]
    #[serde(rename = "tft-19.1c")]
    Tft,
    #[serde(rename = "jcc-19.4", alias = "19.4")]
    Jcc,
}

/// Optional, falsifiable interpretations of two ambiguous interactions.
/// These stay disabled for ordinary forecasts, including TFT comparisons.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct KennenBlock {
    pub use_star_tooltip: bool,
    pub share_seraphine_channel: bool,
}

impl KennenBlock {
    pub fn is_standard(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum TieBreakMode {
    Slot,
    ReverseSlot,
    #[default]
    RandomStream,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum FlatBlockMode {
    #[default]
    PerPacket,
    FirstCastPacket,
    Expanded,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ShieldTimingMode {
    #[default]
    Immediate,
    EndOfTick,
}

/// Serializable, generic mechanism knobs used only by the calibrated JCC path.
/// The default genome mirrors the historical behaviour byte-for-byte.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct RuleGenome {
    pub opening_charge_permille: u16,
    pub opening_move_delay_ticks: u8,
    pub tie_break_mode: TieBreakMode,
    pub cast_lock_extra_ticks: i8,
    pub damage_mana_permille: u16,
    pub flat_block_mode: FlatBlockMode,
    pub through_width_permille: u16,
    pub shield_timing_mode: ShieldTimingMode,
}

impl Default for RuleGenome {
    fn default() -> Self {
        Self {
            opening_charge_permille: 1000,
            opening_move_delay_ticks: 0,
            tie_break_mode: TieBreakMode::RandomStream,
            cast_lock_extra_ticks: 0,
            damage_mana_permille: 1000,
            flat_block_mode: FlatBlockMode::PerPacket,
            through_width_permille: 1000,
            shield_timing_mode: ShieldTimingMode::Immediate,
        }
    }
}

impl RuleGenome {
    pub fn validate(self) -> Result<(), String> {
        if !(500..=1500).contains(&self.opening_charge_permille) {
            return Err("rule_genome.opening_charge_permille 须为 500 至 1500".into());
        }
        if self.opening_move_delay_ticks > 8 {
            return Err("rule_genome.opening_move_delay_ticks 须为 0 至 8".into());
        }
        if !(-4..=8).contains(&self.cast_lock_extra_ticks) {
            return Err("rule_genome.cast_lock_extra_ticks 须为 -4 至 8".into());
        }
        if !(500..=1500).contains(&self.damage_mana_permille) {
            return Err("rule_genome.damage_mana_permille 须为 500 至 1500".into());
        }
        if !(250..=3000).contains(&self.through_width_permille) {
            return Err("rule_genome.through_width_permille 须为 250 至 3000".into());
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Tuning {
    pub ruleset: Ruleset,
    pub kennen_block: KennenBlock,
    /// Total width of a through-line in thousandths of the center-to-center spacing.
    pub through_width_permille: u16,
    pub rule_genome: Option<RuleGenome>,
}

impl Default for Tuning {
    fn default() -> Self {
        Self {
            ruleset: Ruleset::Tft,
            kennen_block: KennenBlock::default(),
            through_width_permille: 1000,
            rule_genome: None,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Patch {
    pub key: usize,
    pub field: String,
    pub index: usize,
    pub old: i32,
    pub value: i32,
    pub apply: bool,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ItemPatch {
    pub tag: String,
    pub field: String,
    pub old: i32,
    pub value: i32,
}

// Every operand below is extracted from the pinned source by tools/coefficients.py.
// Where the upstream table has an optional fourth tier, keep that tier separate.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Mechanics {
    kennen_block_base: i32,
    kennen_block_ap: [i32; 3],
    kennen_expanded_base: [i32; 3],
    neeko_ribbon: [i32; 3],
    ziggs_passive: [i32; 3],
    ashe_arrow: [i32; 3],
    camille_ad: [i32; 3],
    ezreal_ad: [i32; 3],
    ezreal_ap: [i32; 3],
    jax_edm: [i32; 3],
    seraphine_main: [i32; 3],
    seraphine_note: [i32; 3],
    tristana_bomb: [i32; 3],
    briar_slash: [i32; 3],
    syndra_secondary: [i32; 3],
    alune_shared: [i32; 3],
    jinx_ad: [i32; 3],
    shyvana_dragon_hp: [i32; 3],
    aphelios_ad: [i32; 3],
    mundo_flat: [i32; 3],
    mordekaiser_main: [i32; 3],
    mordekaiser_other: [i32; 3],
    nidalee_cat: [i32; 3],
    nidalee_heal: [i32; 3],
    nidalee_spear: [i32; 3],
    pyke_main: [i32; 3],
    pyke_other: [i32; 3],
    tf_card: [i32; 3],
    baron_minion_hit: [i32; 3],
    smeech_circle: [i32; 3],
    smeech_strikes: [i32; 3],
    ekko_rewind_pct: i32,
    evelynn_pen: i32,
    yone_magic_pen: i32,
    yuumi_burst_pct: i32,
    mundo_pct: [i32; 3],
    nidalee_gain: [i32; 3],
    rakan_feathers: [i32; 3],
    vi_punches: [i32; 3],
    tristana_final_pct: i32,
    bodyguard_six_personal: i32,
    ensemble_five_bonus: i32,
    hitmaker_four_ad: i32,
    swiftstriker_five_stack: i32,
    heartsteel_seven_extra: i32,
    kda_shield_pct: i32,
    disco_cast_number: i32,
    garen_synth_pct: i32,
    jazz_member_extra: i32,
    arcanist_team: [i32; 3],
    arcanist_member: [i32; 3],
    adaptive_tank: i32,
    adaptive_radiant_tank: i32,
    dragon_claw_hp_pct: i32,
    randuins_aura: i32,
    gambler_drop_pct: usize,
    forbidden_idol_pct: i32,
    blighting_jewel_shred: i32,
    lich_bane_base: i32,
    aegis_of_dawn_heal_pct: i32,
    horn_extra_mana: i32,
}

fn with_fourth([a, b, c]: [i32; 3], fourth: i32) -> [i32; 4] {
    [a, b, c, fourth]
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    mechanics: Mechanics,
    patches: Vec<Patch>,
    speed_patches: Vec<Patch>,
    skill_patches: Vec<Patch>,
    item_patches: Vec<ItemPatch>,
    violin: [i32; 3],
    fourth_ad: [i32; 3],
    fourth_ap: [i32; 3],
}

static JCC: LazyLock<Snapshot> = LazyLock::new(|| {
    serde_json::from_str(include_str!("jcc-19.4.json")).expect("invalid bundled JCC snapshot")
});
static UNITS: LazyLock<Vec<Stats>> = LazyLock::new(|| {
    let mut units = RULES.units.clone();
    for change in JCC.patches.iter().chain(&JCC.skill_patches) {
        let unit = &mut units[change.key];
        let field = match change.field.as_str() {
            "hp" => &mut unit.hp[change.index],
            "ad" => &mut unit.ad[change.index],
            "armor" => &mut unit.armor,
            "resist" => &mut unit.resist,
            "reach" => &mut unit.reach,
            "speed" => &mut unit.speed,
            "start" => &mut unit.start,
            "cap" => &mut unit.cap,
            "power" => &mut unit.power[change.index],
            "shield" => &mut unit.shield[change.index],
            "heal" => &mut unit.heal[change.index],
            _ => panic!("unrecognized field in bundled snapshot"),
        };
        assert_eq!(*field, change.old, "upstream drift for {change:?}");
        if change.apply {
            *field = change.value;
        }
    }
    units
});

/// The audited numerical profile used by the simulator and the local workbench.
pub fn calibration() -> impl Serialize {
    &*JCC
}

pub fn panel_changes() -> &'static [Patch] {
    &JCC.patches
}

// Shared stats contain one speed, unlike HP and attack. Keep each rank
// independent so a change in the base speed is never counted as an item buff.
static RANKED: LazyLock<[Vec<Stats>; 3]> = LazyLock::new(|| {
    let mut ranks = std::array::from_fn(|_| UNITS.clone());
    for change in &JCC.speed_patches {
        let speed = &mut ranks[change.index][change.key].speed;
        assert_eq!(change.field, "speed");
        assert_eq!(*speed, change.old, "base speed drift for {change:?}");
        if change.apply {
            *speed = change.value;
        }
    }
    ranks
});

pub fn speed_changes() -> &'static [Patch] {
    &JCC.speed_patches
}

pub fn skill_changes() -> &'static [Patch] {
    &JCC.skill_patches
}

pub(crate) fn item_changes() -> &'static [ItemPatch] {
    &JCC.item_patches
}

impl Ruleset {
    /// Zero-based rank. The optional upstream fourth-star sheet uses the third
    /// rank's base speed, with a separate attack and HP table.
    pub fn unit_at(self, key: usize, tier: usize) -> &'static Stats {
        match self {
            Self::Tft => &RULES.units[key],
            Self::Jcc => &RANKED[tier.min(2)][key],
        }
    }

    pub fn units(self) -> &'static [Stats] {
        match self {
            Self::Tft => &RULES.units,
            Self::Jcc => &UNITS,
        }
    }

    pub(crate) fn is_jcc(self) -> bool {
        self == Self::Jcc
    }

    pub(crate) fn base_ad(self, key: usize, tier: usize, original: i32) -> i32 {
        match self {
            Self::Tft => crate::study::calibrated::attack(key, tier, original),
            Self::Jcc => original,
        }
    }

    // ---- Hero skill numerical overrides (JCC 19.4 vs TFT 19.1C) ----

    pub(crate) fn jhin(self, tier: usize) -> (i32, i32, i32) {
        match self {
            Self::Tft => (
                [25, 38, 124][tier],
                [80, 120, 744][tier],
                [14, 21, 104][tier],
            ),
            Self::Jcc => (JCC.violin[tier], JCC.fourth_ad[tier], JCC.fourth_ap[tier]),
        }
    }

    pub(crate) fn kennen_block(self, expanded: bool) -> ([i32; 4], [i32; 4]) {
        match self {
            Self::Tft => ([7; 4], [6, 9, 14, 17]),
            Self::Jcc => {
                let m = &JCC.mechanics;
                let base = if expanded {
                    m.kennen_expanded_base
                } else {
                    [m.kennen_block_base; 3]
                };
                (with_fourth(base, 7), with_fourth(m.kennen_block_ap, 17))
            }
        }
    }

    pub(crate) fn neeko_ribbon(self) -> [i32; 4] {
        match self {
            Self::Tft => [70, 105, 155, 275],
            Self::Jcc => with_fourth(JCC.mechanics.neeko_ribbon, 275),
        }
    }

    pub(crate) fn ziggs_passive(self) -> [i32; 4] {
        match self {
            Self::Tft => [37, 56, 84, 143],
            Self::Jcc => with_fourth(JCC.mechanics.ziggs_passive, 143),
        }
    }

    pub(crate) fn ashe_arrow(self) -> [i32; 4] {
        match self {
            Self::Tft => [35, 53, 80, 135],
            Self::Jcc => with_fourth(JCC.mechanics.ashe_arrow, 135),
        }
    }

    pub(crate) fn camille_ad(self) -> [i32; 4] {
        match self {
            Self::Tft => [180, 270, 450, 800],
            Self::Jcc => with_fourth(JCC.mechanics.camille_ad, 800),
        }
    }

    pub(crate) fn ezreal_ratio(self) -> ([i32; 4], [i32; 4]) {
        match self {
            Self::Tft => ([200, 300, 460, 785], [30, 45, 70, 120]),
            Self::Jcc => (
                with_fourth(JCC.mechanics.ezreal_ad, 785),
                with_fourth(JCC.mechanics.ezreal_ap, 120),
            ),
        }
    }

    pub(crate) fn jax_edm(self) -> [i32; 4] {
        match self {
            Self::Tft => [50, 75, 115, 200],
            Self::Jcc => with_fourth(JCC.mechanics.jax_edm, 200),
        }
    }

    pub(crate) fn seraphine_main(self) -> [i32; 4] {
        match self {
            Self::Tft => [550, 825, 1160, 1975],
            Self::Jcc => with_fourth(JCC.mechanics.seraphine_main, 1975),
        }
    }

    pub(crate) fn seraphine_note(self) -> [i32; 4] {
        match self {
            Self::Tft => [20, 30, 45, 75],
            Self::Jcc => with_fourth(JCC.mechanics.seraphine_note, 75),
        }
    }

    pub(crate) fn tristana_ad(self) -> [i32; 4] {
        match self {
            Self::Tft => [270, 410, 620, 1060],
            Self::Jcc => with_fourth(
                JCC.mechanics
                    .tristana_bomb
                    .map(|n| n * JCC.mechanics.tristana_final_pct / 100),
                1060,
            ),
        }
    }

    pub(crate) fn briar_slash(self) -> [i32; 3] {
        match self {
            Self::Tft => [80, 120, 190],
            Self::Jcc => JCC.mechanics.briar_slash,
        }
    }

    pub(crate) fn ekko_rewind_pct(self) -> i32 {
        match self {
            Self::Tft => 30,
            Self::Jcc => JCC.mechanics.ekko_rewind_pct,
        }
    }

    pub(crate) fn evelynn_pen(self) -> i32 {
        match self {
            Self::Tft => 40,
            Self::Jcc => JCC.mechanics.evelynn_pen,
        }
    }

    pub(crate) fn syndra_secondary(self) -> [i32; 3] {
        match self {
            Self::Tft => [110, 165, 265],
            Self::Jcc => JCC.mechanics.syndra_secondary,
        }
    }

    pub(crate) fn alune_shared(self) -> [i32; 3] {
        match self {
            Self::Tft => [340, 510, 2750],
            Self::Jcc => JCC.mechanics.alune_shared,
        }
    }

    pub(crate) fn garen_synth_pct(self) -> i32 {
        match self {
            Self::Tft => 40,
            Self::Jcc => JCC.mechanics.garen_synth_pct,
        }
    }

    pub(crate) fn jinx_ad(self) -> [i32; 4] {
        match self {
            Self::Tft => [43, 65, 350, 0],
            Self::Jcc => with_fourth(JCC.mechanics.jinx_ad, 0),
        }
    }

    pub(crate) fn shyvana_dragon_hp(self) -> [i32; 3] {
        match self {
            Self::Tft => [250, 450, 3000],
            Self::Jcc => JCC.mechanics.shyvana_dragon_hp,
        }
    }

    pub(crate) fn yone_magic_pen(self) -> i32 {
        match self {
            Self::Tft => 30,
            Self::Jcc => JCC.mechanics.yone_magic_pen,
        }
    }

    pub(crate) fn yuumi_burst_pct(self) -> i32 {
        match self {
            Self::Tft => 40,
            Self::Jcc => JCC.mechanics.yuumi_burst_pct,
        }
    }

    pub(crate) fn aphelios_ad(self) -> [i32; 4] {
        match self {
            Self::Tft => [315, 475, 3000, 0],
            Self::Jcc => with_fourth(JCC.mechanics.aphelios_ad, 0),
        }
    }

    pub(crate) fn mundo_heal(self) -> ([i32; 3], [i32; 3]) {
        match self {
            Self::Tft => ([425, 475, 3000], [10, 10, 100]),
            Self::Jcc => (JCC.mechanics.mundo_flat, JCC.mechanics.mundo_pct),
        }
    }

    pub(crate) fn mordekaiser_mace(self) -> ([i32; 3], [i32; 3]) {
        match self {
            Self::Tft => ([315, 500, 3000], [70, 105, 1500]),
            Self::Jcc => (
                JCC.mechanics.mordekaiser_main,
                JCC.mechanics.mordekaiser_other,
            ),
        }
    }

    pub(crate) fn nidalee_cougar(self) -> ([i32; 3], [i32; 3]) {
        match self {
            Self::Tft => ([150, 225, 2000], [40, 40, 75]),
            Self::Jcc => (JCC.mechanics.nidalee_cat, JCC.mechanics.nidalee_gain),
        }
    }

    pub(crate) fn nidalee_human(self) -> ([i32; 3], [i32; 3]) {
        match self {
            Self::Tft => ([350, 525, 2000], [360, 540, 3000]),
            Self::Jcc => (JCC.mechanics.nidalee_heal, JCC.mechanics.nidalee_spear),
        }
    }

    pub(crate) fn pyke_damage(self) -> ([i32; 4], [i32; 4]) {
        match self {
            Self::Tft => ([300, 470, 4000, 0], [90, 135, 800, 0]),
            Self::Jcc => (
                with_fourth(JCC.mechanics.pyke_main, 0),
                with_fourth(JCC.mechanics.pyke_other, 0),
            ),
        }
    }

    pub(crate) fn tf_card(self) -> [i32; 3] {
        match self {
            Self::Tft => [110, 165, 2000],
            Self::Jcc => JCC.mechanics.tf_card,
        }
    }

    pub(crate) fn baron_minion_hit(self) -> [i32; 4] {
        match self {
            Self::Tft => [35, 55, 250, 0],
            Self::Jcc => with_fourth(JCC.mechanics.baron_minion_hit, 0),
        }
    }

    pub(crate) fn rakan_feathers(self) -> [i32; 3] {
        match self {
            Self::Tft => [8, 8, 32],
            Self::Jcc => JCC.mechanics.rakan_feathers,
        }
    }

    pub(crate) fn smeech_circle(self) -> [i32; 3] {
        match self {
            Self::Tft => [225, 350, 6600],
            Self::Jcc => JCC.mechanics.smeech_circle,
        }
    }

    pub(crate) fn smeech_strikes(self) -> [i32; 3] {
        match self {
            Self::Tft => [200, 300, 2600],
            Self::Jcc => JCC.mechanics.smeech_strikes,
        }
    }

    // ---- Trait numerical overrides (JCC 19.4 vs TFT 19.1C) ----

    pub(crate) fn arcanist_bonus(self, member: bool, count: usize) -> i32 {
        let tier = (count / 2).min(3);
        match (self, member) {
            (Self::Tft, true) => 25 * tier as i32,
            (Self::Tft, false) => [0, 12, 18, 30][tier],
            (Self::Jcc, true) => tier
                .checked_sub(1)
                .map_or(0, |idx| JCC.mechanics.arcanist_member[idx]),
            (Self::Jcc, false) => tier
                .checked_sub(1)
                .map_or(0, |idx| JCC.mechanics.arcanist_team[idx]),
        }
    }

    pub(crate) fn bodyguard_six_personal(self) -> i32 {
        match self {
            Self::Tft => 105,
            Self::Jcc => JCC.mechanics.bodyguard_six_personal,
        }
    }

    pub(crate) fn ensemble_five_bonus(self) -> i32 {
        match self {
            Self::Tft => 22,
            Self::Jcc => JCC.mechanics.ensemble_five_bonus,
        }
    }

    pub(crate) fn hitmaker_four_ad(self) -> i32 {
        match self {
            Self::Tft => 40,
            Self::Jcc => JCC.mechanics.hitmaker_four_ad,
        }
    }

    pub(crate) fn swiftstriker_five_stack(self) -> i32 {
        match self {
            Self::Tft => 22,
            Self::Jcc => JCC.mechanics.swiftstriker_five_stack,
        }
    }

    pub(crate) fn heartsteel_seven_weight(self) -> i32 {
        match self {
            Self::Tft => 220,
            Self::Jcc => 100 + JCC.mechanics.heartsteel_seven_extra,
        }
    }

    pub(crate) fn kda_shield_pct(self) -> i32 {
        match self {
            Self::Tft => 12,
            Self::Jcc => JCC.mechanics.kda_shield_pct,
        }
    }

    pub(crate) fn disco_trigger_casts(self) -> i32 {
        // team_cast reads completed casts BEFORE the current cast increments
        // the counter. Four previously completed casts trigger on number five.
        match self {
            Self::Tft => 5,
            Self::Jcc => JCC.mechanics.disco_cast_number - 1,
        }
    }

    // ---- Item passive numerical overrides (JCC 19.4 vs TFT 19.1C) ----

    pub(crate) fn adaptive_tank_def(self, radiant: bool) -> i32 {
        match (self, radiant) {
            (Self::Tft, false) => 30,
            (Self::Tft, true) => 80,
            (Self::Jcc, false) => JCC.mechanics.adaptive_tank,
            (Self::Jcc, true) => JCC.mechanics.adaptive_radiant_tank,
        }
    }

    pub(crate) fn dragon_claw_hp_pct(self) -> i32 {
        match self {
            Self::Tft => 6,
            Self::Jcc => JCC.mechanics.dragon_claw_hp_pct,
        }
    }

    pub(crate) fn randuins_aura(self) -> i32 {
        match self {
            Self::Tft => 33,
            Self::Jcc => JCC.mechanics.randuins_aura,
        }
    }

    pub(crate) fn gambler_drop_pct(self) -> usize {
        match self {
            Self::Tft => 6,
            Self::Jcc => JCC.mechanics.gambler_drop_pct,
        }
    }

    pub(crate) fn forbidden_idol_pct(self) -> i32 {
        match self {
            Self::Tft => 40,
            Self::Jcc => JCC.mechanics.forbidden_idol_pct,
        }
    }

    pub(crate) fn blighting_jewel_shred(self) -> i32 {
        match self {
            Self::Tft => 3,
            Self::Jcc => JCC.mechanics.blighting_jewel_shred,
        }
    }

    pub(crate) fn lich_bane_base(self) -> i32 {
        match self {
            Self::Tft => 200,
            Self::Jcc => JCC.mechanics.lich_bane_base,
        }
    }

    pub(crate) fn aegis_of_dawn_heal_pct(self) -> i32 {
        match self {
            Self::Tft => 20,
            Self::Jcc => JCC.mechanics.aegis_of_dawn_heal_pct,
        }
    }

    pub(crate) fn vi_punches(self, tier: usize) -> i32 {
        match self {
            Self::Tft => [5, 5, 40][tier],
            Self::Jcc => JCC.mechanics.vi_punches[tier],
        }
    }
    pub(crate) fn horn_extra_mana(self) -> i32 {
        match self {
            Self::Tft => 130,
            Self::Jcc => JCC.mechanics.horn_extra_mana,
        }
    }
    pub(crate) fn jazz_member_extra(self) -> i32 {
        match self {
            Self::Tft => 0,
            Self::Jcc => JCC.mechanics.jazz_member_extra,
        }
    }
    pub(crate) fn horn_legacy_mana(self) -> i32 {
        match self {
            Self::Tft => 2,
            Self::Jcc => 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overlays_leave_synthetic_counters_and_original_snapshot_intact() {
        let (j, t) = (Ruleset::Jcc.units(), Ruleset::Tft.units());
        assert_eq!(panel_changes().len(), 31);
        assert_eq!(panel_changes().iter().filter(|p| p.apply).count(), 28);
        assert_eq!(skill_changes().len(), 34);
        assert_eq!(item_changes().len(), 11);
        assert_eq!(speed_changes().len(), 1);
        assert_eq!(
            [0, 1, 2].map(|t| Ruleset::Jcc.unit_at(55, t).speed),
            [84, 84, 104]
        );
        assert_eq!(Ruleset::Tft.unit_at(55, 2).speed, 84);
        assert_eq!((j[55].cap, j[55].start, j[92].cap), (4, 4, 4));
        assert_eq!((j[55].hp[1], t[55].hp[1]), (1448, 1447));
        assert_eq!((j[11].cap, t[11].cap), (65, 70));
        assert_eq!((j[6].heal[1], t[6].heal[1]), (400, 375));
        assert_eq!((j[69].power[1], t[69].power[1]), (300, 295));
        assert_eq!((j[87].power[2], t[87].power[2]), (320000, 60000));
        assert_eq!(Ruleset::Jcc.jhin(1), (40, 132, 21));
        assert_eq!(Ruleset::Tft.jhin(1), (38, 120, 21));
        assert_eq!(Ruleset::Jcc.base_ad(78, 1, j[78].ad[1]), 127);
        assert_eq!(Ruleset::Tft.base_ad(78, 1, t[78].ad[1]), 128);
    }
}
