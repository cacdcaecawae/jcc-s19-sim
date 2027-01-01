mod studio;
use jcc_s19_sim::{
    board, calibration,
    catalog::CATALOG,
    evaluation::{Case, CaseSet},
    optimization::{Effort, Settings},
    panel_changes, Request, Ruleset,
};
use serde::Serialize;
use std::{
    env, fs,
    io::{self, Read, Write},
    process::ExitCode,
};

const HELP: &str = "jcc-s19-sim | 金铲铲 S19 离线战斗分析

  serve [PORT]              启动本地工作台，默认 127.0.0.1:19719
  evaluate CASE             对照实测记录，输出胜负概率、时长和单位误差
  evaluate-set SET          批量复测一组记录，汇总误差和各项有效样本数
  run INPUT                 单场战报，输入 review=true 时包含回放
  replay INPUT              单场战报及全程状态、动作和逐笔命中
  check INPUT               验证输入并输出站位与羁绊
  sample INPUT RUNS         连续种子批量试验
  compare BEFORE AFTER RUNS 用相同种子做配对对照
  optimize INPUT [MODE]     自动站位。MODE 为 quick、balanced（默认）、deep 或设置 JSON 文件
  grid [PITCH]              56 格坐标和相邻格，默认中心间距 1
  catalog                   形态、装备、羁绊及国服校准数据

INPUT 为 JSON 文件路径，- 表示标准输入。所有数据命令都输出 JSON。
战斗选项可置于参数前后
  --seed N                  单局种子或批量起始种子
  --profile jcc-19.4|tft-19.1c
  --through-width N         直线宽度实验，1000 为原值
  --rule-genome FILE        读取可演化规则基因 JSON，仅作用于 jcc-19.4
  --swap                    双方按各自视角整体换边

示例
  jcc-s19-sim replay examples/duel.json > replay.json
  jcc-s19-sim compare examples/8v8-bare.json examples/8v8.json 48";

#[derive(Default)]
struct Flags {
    seed: Option<u32>,
    profile: Option<Ruleset>,
    width: Option<u16>,
    rule_genome: Option<jcc_s19_sim::RuleGenome>,
    swap: bool,
}
fn read_json<T: serde::de::DeserializeOwned>(path: &str) -> Result<T, String> {
    let mut content = Vec::new();
    if path == "-" {
        io::stdin()
            .read_to_end(&mut content)
            .map_err(|e| e.to_string())?;
    } else {
        content = fs::read(path).map_err(|e| format!("{path} – {e}"))?;
    }
    serde_json::from_slice(&content).map_err(|e| format!("{path} – {e}"))
}
impl Flags {
    fn request(&self, path: &str) -> Result<Request, String> {
        let mut r: Request = read_json(path)?;
        if let Some(n) = self.seed {
            r.seed = n;
        }
        if let Some(p) = self.profile {
            r.profile = p;
        }
        if let Some(w) = self.width {
            r.through_width_permille = w;
        }
        if let Some(genome) = self.rule_genome {
            r.rule_genome = Some(genome);
        }
        if self.swap {
            r.swap_sides();
        }
        Ok(r)
    }
}

fn emit(v: &impl Serialize) -> Result<(), String> {
    let mut out = io::BufWriter::new(io::stdout().lock());
    serde_json::to_writer(&mut out, v).map_err(|e| e.to_string())?;
    out.write_all(b"\n")
        .and_then(|()| out.flush())
        .map_err(|e| e.to_string())
}

fn command() -> Result<(), String> {
    let mut iter = env::args().skip(1);
    let Some(cmd) = iter.next() else {
        println!("{HELP}");
        return Ok(());
    };
    let mut args = vec![];
    let mut flags = Flags::default();
    let mut any_flag = false;
    while let Some(arg) = iter.next() {
        let mut next = || iter.next().ok_or_else(|| format!("缺少 {arg} 的参数"));
        match arg.as_str() {
            "--seed" => flags.seed = Some(next()?.parse().map_err(|_| "种子必须为 u32")?),
            "--profile" => {
                flags.profile = Some(match next()?.as_str() {
                    "jcc-19.4" => Ruleset::Jcc,
                    "tft-19.1c" => Ruleset::Tft,
                    _ => return Err("未知参数版本".into()),
                })
            }
            "--through-width" => {
                flags.width = Some(next()?.parse().map_err(|_| "直线宽度必须为整数")?)
            }
            "--rule-genome" => flags.rule_genome = Some(read_json(&next()?)?),
            "--swap" => flags.swap = true,
            "--help" | "-h" => {
                println!("{HELP}");
                return Ok(());
            }
            _ if arg.starts_with("--") => return Err(format!("未知参数 {arg}")),
            _ => {
                args.push(arg);
                continue;
            }
        }
        any_flag = true;
    }
    if any_flag
        && matches!(
            cmd.as_str(),
            "grid" | "catalog" | "serve" | "evaluate" | "evaluate-set"
        )
    {
        return Err(format!("{cmd} 不接受战斗选项"));
    }
    let count = |v: &str| v.parse::<u32>().map_err(|_| "局数必须是正整数");
    match (cmd.as_str(), args.as_slice()) {
        ("--help" | "-h" | "help", []) => {
            println!("{HELP}");
            Ok(())
        }
        ("--version" | "-V", []) => {
            println!("jcc-s19-sim {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        ("serve", []) => studio::serve(19719),
        ("serve", [port]) => studio::serve(port.parse().map_err(|_| "端口须为 0–65535")?),
        ("evaluate-set", [file]) => emit(&read_json::<CaseSet>(file)?.evaluate()?),
        ("evaluate", [file]) => {
            let case: Case = read_json(file)?;
            let plan = case.request.prepare()?;
            emit(&plan.evaluate(case.runs, &case.actual)?)
        }
        ("catalog", []) => emit(
            &serde_json::json!({"catalog":&*CATALOG,"panel_changes":panel_changes(),"calibration":calibration()}),
        ),
        ("grid", []) => emit(&board::grid(1.)?),
        ("grid", [p]) => emit(&board::grid(p.parse().map_err(|_| "格心间距必须为数值")?)?),
        ("check", [file]) => emit(&flags.request(file)?.prepare()?.opening()),
        ("run" | "replay", [file]) => {
            let r = flags.request(file)?;
            let plan = r.prepare()?;
            let result = plan.simulate(r.seed, cmd == "replay" || r.review)?;
            emit(&result)
        }
        ("sample", [file, n]) => emit(&flags.request(file)?.prepare()?.sample(count(n)?)?),
        ("optimize", [file]) => emit(
            &flags
                .request(file)?
                .prepare()?
                .optimize(&Settings::default())?,
        ),
        ("optimize", [file, mode]) => {
            let settings = match mode.as_str() {
                "quick" | "balanced" | "deep" => Settings {
                    effort: match mode.as_str() {
                        "quick" => Effort::Quick,
                        "deep" => Effort::Deep,
                        _ => Effort::Balanced,
                    },
                    ..Default::default()
                },
                "-" if file == "-" => return Err("最多一份输入可以来自标准输入".into()),
                path => read_json(path)?,
            };
            emit(&flags.request(file)?.prepare()?.optimize(&settings)?)
        }
        ("compare", [first, second, n]) => {
            if first == "-" && second == "-" {
                return Err("最多一份输入可以来自标准输入".into());
            }
            let a = flags.request(first)?.prepare()?;
            let b = flags.request(second)?.prepare()?;
            let result = a.compare(&b, count(n)?)?;
            emit(&result)
        }
        _ => Err(format!("命令或参数个数有误\n{HELP}")),
    }
}
fn main() -> ExitCode {
    match command() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("jcc-s19-sim – {e}");
            ExitCode::from(2)
        }
    }
}
