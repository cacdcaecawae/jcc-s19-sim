# 实战训练集

本目录保存 `jcc-training-case/1` 结构化文本，来源是公开直播回放的链接与精确秒数。仓库不保存原始视频、截图或版权素材。

每个案例包含标准 `request`、由关键帧和结算画面整理的 `actual`、补丁置信度和证据说明。看不清的英雄、装备、首次施法或事件必须写入 `unknown_notes`，不能从结局倒推。

`train`、`holdout`、`post_match_review` 按 `match_id` 严格隔离。`pending_review.json` 是尚未达到可评分清晰度的候选片段，不进入拟合。运行 `python3 tools/fit_rules.py` 读取清单并输出分组指标。
