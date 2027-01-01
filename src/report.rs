//! Actor IDs are stable for the duration of a fight, including summons.
use crate::{
    board::{Side, COLUMNS, ROWS_PER_SIDE},
    input::{Member, Prepared, Request, TraitCount, MODEL},
};
use s19sim::{
    combat::{DamageRecord, Frame, Gear, Ledger, Movement, ResultData, Stun, Summon, LIMIT},
    rng::Random,
};
use serde::Serialize;

pub const STEP_MS: i32 = 250;
pub const UPSTREAM: &str = "c2856c45a23456cce6ed61591aa67625d52704ae";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Board,
    Opponent,
    DoubleKo,
    Timeout,
}

pub(crate) fn outcome(run: &ResultData) -> Outcome {
    match run.signed.cmp(&0) {
        std::cmp::Ordering::Greater => Outcome::Board,
        std::cmp::Ordering::Less => Outcome::Opponent,
        std::cmp::Ordering::Equal if run.summary.iter().all(|r| r.0 <= 0) => Outcome::DoubleKo,
        std::cmp::Ordering::Equal => Outcome::Timeout,
    }
}

#[derive(Debug, Serialize)]
pub struct Opening<'a> {
    pub schema: &'static str,
    pub upstream: &'static str,
    pub version: &'static str,
    pub columns: usize,
    pub rows_per_side: usize,
    pub tick_ms: i32,
    pub max_ticks: i32,
    pub request: Request,
    pub board: &'a [Member],
    pub opponent: &'a [Member],
    pub board_traits: &'a [TraitCount],
    pub opponent_traits: &'a [TraitCount],
    pub instruments: [&'a [i32]; 2],
    pub assumptions: Vec<&'static str>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Score {
    pub actor: usize,
    pub side: Side,
    pub name: &'static str,
    pub hp: i32,
    pub damage: i64,
    pub hp_damage: i64,
    pub shield_damage: i64,
    pub taken_hp: i64,
    pub absorbed: i64,
    pub overkill: i64,
    pub casts: usize,
    pub first_cast_ms: Option<i32>,
}

#[derive(Debug, Serialize)]
pub struct Snapshot {
    pub tick: i32,
    pub actors: Vec<ActorState>,
}
#[derive(Debug, Serialize)]
pub struct ActorState {
    pub cell: usize,
    pub hp: i32,
    pub max_hp: i32,
    pub mana: i32,
    pub mana_cap: i32,
    pub shield: i32,
    pub target: Option<usize>,
    pub action: &'static str,
    pub hp_damage: i32,
    pub absorbed: i32,
}

#[derive(Debug, Serialize)]
pub struct Launch {
    pub tick: i32,
    pub source: usize,
    pub target: Option<usize>,
}
#[derive(Debug, Serialize)]
pub struct EquipmentChange {
    pub tick: i32,
    pub actor: usize,
    pub item: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replaces: Option<u32>,
}
#[derive(Debug, Serialize)]
pub struct Replay {
    pub equipment: Vec<EquipmentChange>,
    pub frames: Vec<Snapshot>,
    pub movements: Vec<Movement>,
    pub stuns: Vec<Stun>,
    pub attacks: Vec<Launch>,
    pub casts: Vec<Launch>,
    pub hits: Vec<DamageRecord>,
}
#[derive(Debug, Serialize)]
pub struct Report<'a> {
    pub opening: Opening<'a>,
    pub seed: u32,
    pub outcome: Outcome,
    pub duration_ms: i32,
    pub scores: Vec<Score>,
    pub summons: Vec<Summon>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replay: Option<Replay>,
}

impl Prepared {
    pub fn opening(&self) -> Opening<'_> {
        let [a, b] = &self.teams;
        let mut assumptions = vec![
            "离线估算。索敌、时间步和技能几何沿用上游模型，未经手游实战录像验收。",
            "羁绊按开局形态和纹章显示，未计强化引起的变形。特殊效果待核验，历史和局外奖励取默认值。",
        ];
        if !self.gear_events.is_empty() {
            assumptions.push("包含约定的中途穿装。向上对齐到最近的 250 毫秒，持有者已阵亡或战斗已结束则跳过。若时间来自录像，只能用于事后复盘。");
        }
        if self.tuning.kennen_block.use_star_tooltip {
            assumptions
                .push("格挡实验已开启。凯南二、三星按图鉴展开文本去掉固定 7 点减伤，尚未验证。");
        }
        if self.tuning.kennen_block.share_seraphine_channel {
            assumptions.push(
                "格挡实验已开启。萨勒芬妮同次施法的连续伤害对凯南只触发一次固定减伤，尚未验证。",
            );
        }
        if self.tuning.ruleset == crate::Ruleset::Jcc {
            assumptions.push("国服实验参数已对齐 19.4 基础面板及已核对的英雄技能、装备与羁绊数值；索敌、时间步、几何与未核验机制仍沿用 TFT 19.1C。");
        }
        if self.tuning.through_width_permille != 1000 {
            assumptions.push("修改了 through 直线判定的宽度，此项为几何实验。");
        }
        if self
            .tuning
            .rule_genome
            .is_some_and(|genome| genome != s19sim::profile::RuleGenome::default())
        {
            assumptions.push("已启用外置 RuleGenome。基因只作用于 Ruleset::Jcc 的通用机制实验，不会覆盖默认 jcc-19.4 或 tft-19.1c 行为。");
        }
        if self.teams.iter().any(|t| {
            t.traits.iter().any(|g| g.id == 508 && g.tier > 0) && t.instrument_cells.is_empty()
        }) {
            assumptions.push("海之歌已达到门槛但未指定乐器格。按无乐器覆盖计算。");
        }
        if self
            .teams
            .iter()
            .zip([&self.request.board_options, &self.request.opponent_options])
            .any(|(t, o)| t.traits.iter().any(|g| g.id == 511 && g.tier > 0) && o.idol.is_none())
        {
            assumptions.push("摇滚恶魔已达到门槛，未给雕像位置时按内核的自动选格规则处理。");
        }
        let has_gear = |pred: fn(Gear) -> bool| {
            self.teams
                .iter()
                .flat_map(|t| &t.gear)
                .flatten()
                .copied()
                .any(pred)
        };
        if has_gear(|g| matches!(g, Gear::Thief | Gear::RadiantThief)) {
            assumptions.push("秘法手套 / 光明版秘法手套在每局按随机种子抽取两件随机装备。");
        }
        if self.teams.iter().any(|t| t.economy.gambler_omitted()) {
            assumptions.push("投机者之刃未传金币存款时按 0 金币计算额外攻速。");
        }
        if self.teams.iter().any(|t| t.economy.gambler_explicit_zero()) {
            assumptions.push("投机者之刃按显式传入的 0 金币计算，保留基础攻速。");
        }
        if self.teams.iter().any(|t| t.economy.gambler_capped()) {
            assumptions.push(
                "投机者之刃存款超过 30 金币，战斗额外攻速按 30 金币封顶计算（已保留原始存款值）。",
            );
        }
        if self.teams.iter().any(|t| t.any_cappa_hats_omitted) {
            assumptions.push("帽子饮品按开局 0 层帽子计算。");
        }
        if self.teams.iter().any(|t| t.has_user_history) {
            assumptions.push("已计入开局传入的强化历史计数、持有者标记与棋子个人层数。");
        }
        if self
            .teams
            .iter()
            .any(|t| t.resolved_choices.has_experimental_choices())
        {
            assumptions.push("已接入合奏组合、娑娜客串乐队、大触打击乐分贝或作曲家稀有度条件；相关结算暂沿用校准模型，尚未经国服实战录像逐项验收。");
        }
        if self
            .teams
            .iter()
            .any(|t| t.resolved_choices.unused_band_rarities())
        {
            assumptions.push(
                "已传入作曲家商店稀有度 band_rarities，但对应阵营未上阵玛尔扎哈，当前不生效。",
            );
        }
        Opening {
            schema: "jcc-s19-sim/1",
            upstream: UPSTREAM,
            version: env!("CARGO_PKG_VERSION"),
            columns: COLUMNS,
            rows_per_side: ROWS_PER_SIDE,
            tick_ms: STEP_MS,
            max_ticks: LIMIT,
            request: self.request.clone(),
            board: &a.members,
            opponent: &b.members,
            board_traits: &a.traits,
            opponent_traits: &b.traits,
            instruments: [&a.instrument_cells, &b.instrument_cells],
            assumptions,
        }
    }

    pub(crate) fn fast(&self, seed: u32) -> ResultData {
        self.with_inputs(seed, |inputs| {
            self.battle()
                .resolve_opening(&mut Random::seed(&[seed]), MODEL, inputs)
        })
    }

    pub fn simulate(&self, seed: u32, include_replay: bool) -> Result<Report<'_>, String> {
        let (mut run, mut log) = self.with_inputs(seed, |inputs| {
            self.battle()
                .review(&mut Random::seed(&[seed]), MODEL, inputs, include_replay)
        });
        let hits = log.damage.take().ok_or("缺少伤害账本")?;
        let mut scores = vec![];
        for m in self.teams.iter().flat_map(|t| &t.members) {
            scores.push(Score::new(m.actor, m.side, m.name, &run));
        }
        for s in &run.summons {
            if s.index != scores.len() {
                return Err("召唤物索引不连续".into());
            }
            let side = if s.side == 0 {
                Side::Board
            } else {
                Side::Opponent
            };
            scores.push(Score::new(s.index, side, s.kind, &run));
        }
        for &(tick, i, _) in &log.casts {
            scores[i].casts += 1;
            scores[i].first_cast_ms.get_or_insert(tick * STEP_MS);
        }
        for hit in &hits {
            let c = &hit.contact;
            let a = &mut scores[c.source];
            a.hp_damage += i64::from(c.hp_lost);
            a.shield_damage += i64::from(c.absorbed);
            a.overkill += i64::from(c.overkill);
            a.damage = a.hp_damage + a.shield_damage;
            let b = &mut scores[c.target];
            b.taken_hp += i64::from(c.hp_lost);
            b.absorbed += i64::from(c.absorbed);
        }
        for a in &scores {
            if (a.hp_damage, a.shield_damage)
                != (
                    i64::from(run.summary[a.actor].1),
                    i64::from(run.shield_damage[a.actor]),
                )
            {
                return Err(format!("棋子 {} 的逐笔伤害与终局累计值不一致", a.actor));
            }
        }
        let replay = if include_replay {
            Some(Replay::build(
                std::mem::take(&mut run.frames),
                log,
                hits,
                run.ticks,
                scores.len(),
            )?)
        } else {
            None
        };
        let mut opening = self.opening();
        opening.request.seed = seed;
        opening.request.review = include_replay;
        Ok(Report {
            opening,
            seed,
            outcome: outcome(&run),
            duration_ms: run.ticks * STEP_MS,
            scores,
            summons: run.summons,
            replay,
        })
    }
}

impl Score {
    fn new(actor: usize, side: Side, name: &'static str, run: &ResultData) -> Self {
        Self {
            actor,
            side,
            name,
            hp: run.summary[actor].0,
            damage: 0,
            hp_damage: 0,
            shield_damage: 0,
            taken_hp: 0,
            absorbed: 0,
            overkill: 0,
            casts: 0,
            first_cast_ms: None,
        }
    }
}

impl Replay {
    fn build(
        rows: Vec<Vec<Frame>>,
        mut log: Ledger,
        hits: Vec<DamageRecord>,
        ticks: i32,
        n: usize,
    ) -> Result<Self, String> {
        let maxima = log.maxima.take().ok_or("缺少生命上限记录")?;
        if rows.len() != ticks as usize + 1 || rows.len() != maxima.len() {
            return Err("回放长度与战斗步数不一致".into());
        }
        let mut frames = Vec::with_capacity(rows.len());
        for (t, (row, caps)) in rows.into_iter().zip(maxima).enumerate() {
            if row.len() != n || caps.len() != n {
                return Err("回放的单位数量不一致".into());
            }
            let actors = row
                .into_iter()
                .zip(caps)
                .map(
                    |(
                        Frame(
                            cell,
                            hp,
                            hp_damage,
                            mana,
                            shield,
                            target,
                            action,
                            absorbed,
                            mana_cap,
                        ),
                        max_hp,
                    )| ActorState {
                        cell,
                        hp,
                        max_hp,
                        hp_damage,
                        mana,
                        shield,
                        target: usize::try_from(target).ok(),
                        action,
                        absorbed,
                        mana_cap,
                    },
                )
                .collect();
            frames.push(Snapshot {
                tick: t as i32,
                actors,
            });
        }
        let attacks = log
            .attacks
            .into_iter()
            .map(|(tick, source, target)| Launch {
                tick,
                source,
                target: Some(target),
            })
            .collect();
        let casts = log
            .casts
            .into_iter()
            .map(|(tick, source, target)| Launch {
                tick,
                source,
                target: usize::try_from(target).ok(),
            })
            .collect();
        let item_id = |gear| {
            crate::catalog::CATALOG
                .items
                .iter()
                .find(|i| i.tag == gear)
                .map(|i| i.id)
                .ok_or("穿装事件引用了未知装备")
        };
        let equipment = log
            .equipment
            .into_iter()
            .map(|(tick, actor, item, part)| {
                Ok(EquipmentChange {
                    tick,
                    actor,
                    item: item_id(item)?,
                    replaces: part.map(item_id).transpose()?,
                })
            })
            .collect::<Result<_, String>>()?;
        Ok(Self {
            equipment,
            frames,
            attacks,
            casts,
            hits,
            movements: log.movements,
            stuns: log.stuns,
        })
    }
}
