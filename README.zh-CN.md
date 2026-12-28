# Model Tier Router（模型分档路由 Skill）

一个开源、**完全基于权威评测数据**的 Agent Skill：定期拉取公开 Coding 基准榜单、探测本机实际可用模型，并用确定性规则把 `(model, effort)` 分成 **Frontier（旗舰攻坚）/ Standard（主力开发）/ Quick（快速执行）** 三档，供主 Agent 动态派发子 Agent 使用。

[English README](README.md)

## 解决什么问题

- **与 App 发版解耦**：模型每两三个月迭代一次，通过独立 Skill + 定时更新榜单维护分档，不用频繁改客户端代码。
- **杜绝模型拍脑袋猜定位**：不靠 LLM 记忆判断“谁是旗舰、谁更快”，每条推荐都带数据源、同步时间和原始分。
- **按 `(model, effort)` 精准分档**：同一个模型不同 reasoning effort 差距极大（如 `GPT-6.3 Astra (max)` 首答 192s，而 `medium` 只要 3.2s）。
- **守住 Coding 质量下限**：`quick` 档设有硬门槛（Terminal-Bench ≥ 48%、FrontierCode ≥ 33%），避免超便宜但写代码容易翻车的模型污染快速档。
- **兼容本地实测联动**：自动读取本地 `model-bench` 的 `perf_runs.json` / `rubric_scores.json` 作为补充证据，无公开榜的模型会如实标注 `local-bench-only` 或 `unranked`。

## 权威数据源

1. **Artificial Analysis Coding Agent Index v2.1** — 真实 Coding Agent 组合实测（Index、Terminal-Bench 4.1、FrontierCode 2.0、SWE-Atlas-QnA、真实任务耗时与单任务成本）。
2. **Artificial Analysis Intelligence Index v5.1（保留全量 effort）** — 各 effort 档位分数、实测输出速度（tok/s）与首答延迟（TTFA）。
3. **Vals Index v2.3** — 跨行业 Agentic Coding 辅助校验。
4. **models.dev + OpenRouter** — 官方每百万 token 定价与模型发布日期。

## 快速上手

需 Node.js >= 20（零外部依赖）：

```bash
# 拉取权威榜 + 探测本机可用模型 + 输出三档结果
npm run update

# 直接获取给 MausBot start_thread 使用的 model_selection
node scripts/recommend.mjs --tier frontier --format mausbot
node scripts/recommend.mjs --tier standard --format mausbot
node scripts/recommend.mjs --tier quick --format mausbot

# 按 API 按量计费视角重排
node scripts/rank-tiers.mjs --billing api
```

## 开源协议

[MIT](LICENSE)
