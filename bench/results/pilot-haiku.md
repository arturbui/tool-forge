# Haiku pilot (tasks 1-8)

Generated 2026-12-18 12:28 UTC from `bench/runs/*/results.jsonl`. Graded by `bench/lib/grade.ts` against expected answers; the agent's own report is not used.

**Headline.** Started with 0 tools; after 8 tasks the learning run had 6 active tools. Success rate 100% (100% overall, against 100% for the baseline that starts every task with 0 tools; cost $0.18 vs $0.14).

## Runs

| Run | Mode | Model | Effort | Tasks | Max turns | Timeout | Budget/task |
|---|---|---|---|---|---|---|---|
| pilot-haiku-learning | learning | haiku | medium | 8 | 80 | 25 min | $4.00 |
| pilot-haiku-baseline | baseline | haiku | medium | 8 | 80 | 25 min | $4.00 |

## Success rate and tool count every 10 tasks

| After task | Learning: last window | Learning: overall | Learning: active tools | Baseline: last window | Baseline: overall | Learning cost | Baseline cost |
|---|---|---|---|---|---|---|---|
| 8 | 100% (8/8) | 100% | 6 | 100% (8/8) | 100% | $0.18 | $0.14 |

"Last window" is the success rate of those (up to) 10 tasks alone; "overall" is cumulative. The baseline resets the registry before every task, so it has no tool count to carry.

## Totals

| | pilot-haiku-learning | pilot-haiku-baseline |
|---|---|---|
| Tasks passed | 8/8 (100%) | 8/8 (100%) |
| Total cost (API-equivalent) | $0.18 | $0.14 |
| Cost per task | $0.02 | $0.02 |
| Total time | 12.5 min | 9.3 min |
| Time per task | 1.6 min | 1.2 min |
| Tokens (incl. cache) | 1.1M | 677k |
| Timeouts / turn limit / budget limit | 0 / 0 / 0 | 0 / 0 / 0 |
| No ANSWER line | 0 | 0 |
| New tools published | 6 | 7 |
| New versions published | 1 | 0 |
| Fix rounds (failed publishes + rejected reviews) | 9 (6 + 3) | 3 (0 + 3) |
| Active tools at the end | 6 | 1 |

## Gap decisions (knowing when not to build)

| | pilot-haiku-learning | pilot-haiku-baseline |
|---|---|---|
| build | 7 | 7 |
| extend | 1 | 0 |
| compose | 0 | 0 |
| skip | 1 | 1 |
| other | 0 | 0 |
| Tasks with no gap reported | 0/8 | 0/8 |
| Gaps without this task's task_id | 0 | 0 |
| "Not worth a tool" tasks that built one anyway | 0/1 | 0/1 |

"Not worth a tool" is the task author's label (`build_worthy: false` in `bench/tasks.jsonl`: one-off lookups and trivial questions), not something the grader checks.

## How passed tasks were solved

| | pilot-haiku-learning | pilot-haiku-baseline |
|---|---|---|
| Built a tool or version | 7 (88%) | 7 (88%) |
| Reused existing tools only | 0 (0%) | 0 (0%) |
| No forge tool called | 1 (13%) | 1 (13%) |

"Reused" means the task published nothing and called at least one tool that was active before it started (in the baseline that can only happen within the same task, so it stays near zero by design).

## Success by task family

| Family | pilot-haiku-learning | pilot-haiku-baseline |
|---|---|---|
| dates | 1/1 | 1/1 |
| numbers | 1/1 | 1/1 |
| sales | 3/3 | 3/3 |
| text | 2/2 | 2/2 |
| trivial | 1/1 | 1/1 |

## Failures

None.

## What weakens this comparison

- **One run per mode.** Agent runs are noisy; a few tasks flipping would move the rates by several points. No confidence intervals.
- **One task order.** Tools built early help later tasks of the same family; a different order would give different curves. The task set was written to overlap on purpose, so it favours reuse.
- **The task author also wrote the expected answers** (computed by `bench/make-tasks.ts`). Where a prompt is ambiguous, both modes suffer equally, but it is still one person's reading.
- **Builder and tester share assumptions.** They are the same model reading the same spec, so a misunderstanding of the spec passes its own tests. The grader catches it only when it changes the final answer.
- **Cost is the API-equivalent price** reported by `claude -p`; on a subscription it is not what was billed, but usage limits still apply.
- **Baseline is not "no tools".** It still builds tools inside each task; it just can't keep them. It measures the value of persistence, not of tool building itself.
