//! Deterministic, headless formation analysis for JCC S19.
pub mod batch;
pub mod board;
pub mod catalog;
pub mod evaluation;
mod input;
pub mod optimization;
pub mod report;
pub mod timed;

pub use input::{
    ConditionScope, DraftSide, InputContractField, Member, MissingPolicy, Options, Placement,
    Prepared, Request, SideHistoryInput, Track, TraitCount, UnitBoostsInput, UnitHistoryInput,
    OPENING_CONDITION_CONTRACT,
};
pub use s19sim::profile::{
    calibration, panel_changes, FlatBlockMode, RuleGenome, Ruleset, ShieldTimingMode, TieBreakMode,
};

#[cfg(test)]
mod regression;
