# AlphaJCC

AlphaJCC 是一个**基于大模型理解直播录像、实战训练集与启发式规则拟合的金铲铲 S19 战斗引擎**。核心产物是可复现的 Rust 推演内核和一套能被人类、GPT 以及测试工具共同阅读的实战 JSON。项目不把像素识别当成主线，也不声称仅凭单场录像就能证明完整手游机制。

## 新主线闭环

```mermaid
flowchart LR
  A[公开直播回放链接] --> B[GPT 多模态看关键帧与结算图]
  B --> C[data/training 结构化案例]
  C --> D[固定种子批跑 Ruleset::Jcc]
  D --> E[训练集 / 留出集评分]
  E --> F[提出一条通用机制假设]
  F --> G[最小 Rust 改动与单测]
  G --> D
```

1. **理解录像**。从公开页面的精确秒数开始，人工或 GPT 直接查看战前开局图、战中关键帧和结算图，记录英雄、星级、装备、强化、羁绊、站位、走位、首次施法、血量变化、胜负、时长和伤害。看不清的内容保留为 `unknown_notes`。
2. **沉淀训练集**。`data/training/` 只保存文本 JSON、公开链接、时间戳和补丁置信度，不保存版权原片。案例按 `match_id` 整体分到 `train`、`holdout` 或 `post_match_review`，防止同一对局泄漏到不同分组。
3. **演化规则**。`data/rule-space.json` 声明通用机制基因，`tools/fit_rules.py` 计算复合 Loss，`tools/evolve_rules.py` 让候选在训练集赛马，再用严格按 `match_id` 隔离的留出集做晋升护栏。默认每代所有候选都接受留出检查；只有训练 Loss 下降、留出 Loss 不恶化且全量回归全绿时才保留 `R_best`。如需低成本探索，可显式传 `--holdout-top N`，但历史会标记为部分覆盖，不能当作完整留出验证。

当前内核仍是实验性离线估算。国服数值从 `crates/s19-core/src/jcc-19.4.json` 载入，索敌、时间步、几何和未核验机制的状态见[《引擎规则》](docs/引擎规则.md)。首轮案例主要来自历史补丁，不能直接当作 19.2e 数值结论。

## 实战训练集与公开直播视频来源

仓库不上传原始视频、截图或剪辑。下表的链接、秒数和补丁标签让任何人都能复核，历史补丁用于探索跨补丁底层机制，19.2e 源用于最新数值和盲测。`low` 表示视频元数据不足以确认小版本，`medium` 表示公开日期与补丁生效时间相符但仍待逐段复核。

| ID | 主播 / 日期 | 公开回放 | 补丁 | 置信度 | 用途、回合与复核秒数 |
|---|---|---|---|---|---|
| `cola12` | 可乐 · 12 月 12 日 | [B站回放](https://www.bilibili.com/video/BV19NywzXET1/) | 历史补丁 | low | 训练集，A 2-1，235.667s |
| `cola21` | 可乐 · 12 月 21 日 | [B站回放](https://www.bilibili.com/video/BV155UZzfExf/) | 历史补丁 | low | 历史调试样本，暂无冻结回合 |
| `mumu19` | 木木ney · 12 月 19 日 | [B站回放](https://www.bilibili.com/video/BV1EUU5z2Edd/) | 历史补丁 | low | 调试样本，M 2-2 待复核，749.333s |
| `xppp18` | xppp · 12 月 18 日 | [B站回放](https://www.bilibili.com/video/BV1uzUaz2EpA/) | 历史补丁 | low | 留出对照，X 2-1 296.333s、Y 2-2 367.000s、Y 2-3 432.333s |
| `cola06` | 可乐 · 12 月 6 日 | [B站回放](https://www.bilibili.com/video/BV1d6CTzgExe/) | 历史补丁 | low | 复盘集，H 2-1 348.000s，含中途穿装 |
| `xiaoye31` | 小叶杯 S3 · 12 月 31 日 21 点场 | [B站回放](https://www.bilibili.com/video/BV1zH2hzHELh/) | 19.2e | medium | 最新补丁候选，待提取训练集 |
| `tianye31` | 田野跨年回放 · 12 月 31 日 22 点场 | [B站回放](https://www.bilibili.com/video/BV1xy2bzZEhD/) | 19.2e | medium | 最新补丁候选，待提取训练集 |

首批可评分案例位于 [`data/training/`](data/training/)，共有 5 个案例和 3 个独立对局。`mumu19`、`cola06` 的新增清晰度不足片段与最新 19.2e 来源放在 `pending_review.json`，没有被猜测性地加入评分。

## 运行拟合评分器

```sh
cargo build --locked --release
python3 tools/fit_rules.py --out out/verify/fit-rules-baseline.json
```

评分器会先调用 `jcc-s19-sim check -` 校验每个开局 JSON，再按固定种子批跑 `replay`。需要快速检查时可使用 `--runs 8`，正式报告建议保留默认 64 次。输出包含三个分组和误差 Top 案例，重复执行得到相同 JSON。

评分任意规则基因：

```sh
python3 tools/fit_rules.py --genome data/evolved-rule-genome.json --out out/verify/fit-evolved.json
./target/release/jcc-s19-sim replay --rule-genome data/evolved-rule-genome.json examples/8v8.json
```

运行多代赛马并保留完整历史：

```sh
python3 tools/evolve_rules.py --generations 4 --population 8 --runs 8 \
  --out-dir out/evolution --evolved-out data/evolved-rule-genome.json
```

演化历史会记录 `loss_match_weighted` 口径、候选数、实际留出检查数和覆盖率，以及留出回合数和独立对局数。训练集或留出集没有独立对局、或者所需评分不是有限数时，中止演化。默认 `population=8` 时覆盖率为 100%；`--holdout-top 3` 只适合快速探索，不能据此声称所有候选都接受了留出集检验。当前留出集只有一个独立原始对局（3 个回合），且参与候选选择，仅属于开发验证，不是盲测。

`data/evolved-rule-genome.json` 是实验候选，默认 `jcc-19.4` 不会被覆盖。

## 命令行与工作台

```sh
SIM=./target/release/jcc-s19-sim
"$SIM" run examples/duel.json
"$SIM" replay examples/duel.json > out/duel.json
"$SIM" check examples/8v8.json
"$SIM" sample examples/8v8.json 1000 > out/1000.json
"$SIM" compare examples/8v8-jhin.json examples/8v8.json 48 > out/compare.json
"$SIM" optimize examples/8v8-jhin.json balanced > out/positions.json
"$SIM" evaluate examples/observed-timed.json > out/observed-timed.json
"$SIM" evaluate-set examples/observed-set.json > out/observed-set.json
```

`run`、`replay`、`sample`、`compare`、`optimize` 和 `evaluate` 共用 Rust 内核。每方最多 4 行 7 列，`hero` 和 `items` 可填中文名称或图鉴编号。`board_options`、`opponent_options` 支持等级、乐器、偶像、复制、聚光灯、真假身、先后手偏置和单人强化。`augments`、`AugmentHistory`、投机者金币、合奏与客串等战前条件已经在输入映射、`study/choices.rs`、`study/history.rs`、`study/mix.rs` 与 `src/economy.rs` 接入，具体字段以 `check` 输出为准。

macOS 可运行 [启动工作台.command](启动工作台.command)，或执行 `cargo run --locked --release -- serve` 后打开 <http://127.0.0.1:19719/>。工作台可以查看阵容、逐帧回放、血量和中途穿装，联调时使用临时端口，不要重启已有服务。

## 可选辅助工具

原有录像测量和 `/grid` 动图工具继续可用，它们只负责毫秒级切回合、测量 2D 格位、血条和蓝条，不能替代 GPT 对英雄、装备、强化、羁绊和分歧机制的理解。需要时运行：

```sh
node tools/build_grid_converter.mjs
node tools/build_grid_converter.mjs out/grid/index.html --no-art
node tools/analyze_recording.mjs --help
```

`web/vision.mjs`、`web/trace.mjs`、`tools/analyze_recording.mjs`、`tools/export_round_pack.mjs` 和 `/grid` 保留用于辅助复核，不再向纯像素认英雄方向扩写。原始视频和本机截图放在忽略目录 `out/`。

## 开发与验证

```sh
python3 tools/work.py check
python3 tools/verify.py quick
cargo test --locked --workspace
node --test tests/*.test.mjs
python3 -m unittest discover -s tests -p 'test_*.py' -v
python3 tools/verify.py full --source-dir out/audit/source --reports out/audit/reports
```

完整报告写入 `out/verify/`，进化历史写入 `out/evolution/history.json`。物理底座保持固定，规则探索通过 `RuleGenome` 只作用于 `Ruleset::Jcc`，保留 `Ruleset::Tft` 的行为和回归测试。不要把训练集中的胜负魔数写进引擎，也不要自动提交或推送。

项目协作入口见 [AGENTS.md](AGENTS.md)、[任务看板](docs/任务看板.md)、[测试计划](docs/测试计划.md) 和[交接流程](docs/多Agent协作.md)。上游许可见 [crates/s19-core/UPSTREAM.md](crates/s19-core/UPSTREAM.md) 与 [Apache-2.0](crates/s19-core/LICENSE)。
