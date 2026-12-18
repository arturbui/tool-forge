# Devlog

What happened when a real agent (Claude Code in `playground/`) used tool-forge. Newest first. Facts come from `registry/log.jsonl`, the playground session transcripts and the git history. Commit hashes refer to this repository.

---

## 2026-12-18: Benchmark: harness and pilot

**What happened.** Roadmap step 5. `bench/` holds 60 tasks in 11 families, a runner that feeds them to `claude -p` one fresh session at a time, a grader that checks a final `ANSWER: <json>` line against computed expected answers, and a report. There are two modes over the same tasks: `learning` (one registry for the whole run) and `baseline` (the registry is wiped before every task). The dashboard got a per-task panel for benchmark logs. The pilot ran tasks 1–8 in both modes with Sonnet at medium effort.

| Pilot, tasks 1–8 | learning | baseline |
|---|---|---|
| Passed | 8/8 | 8/8 |
| Cost (API-equivalent) | $1.73 | $1.75 |
| Time | 8.5 min | 9.7 min |
| New tools published | 6 | 7 |
| Review rejections | 3 | 4 |
| Gaps | build 6, compose 1, skip 1 | build 7, skip 1 |

- **Task 3 was the first reuse.** The learning run answered "revenue per region" with `csv_sum_product` from task 1 and logged a `compose` gap. The baseline built `csv_group_sum` for it.
- **Task 5** ("What's max_retries in config.json?", marked not worth a tool) got a `skip` gap in both modes and no tool. That's the "knowing when not to build" case the gap log was made for.
- **Reuse isn't automatic.** In task 6 the learning run built `csv_group_sum` anyway, although it had composed `csv_sum_product` for a similar question in task 3.
- **The reviewer now does real work:** 7 rejections across 16 sessions, where the demo run had 1 in 7 tools. Failed publishes are still 0, so the builder and tester still agree with each other every time.

**Why it mattered.**
- **The isolation problem was worse than expected.** The plan was `--setting-sources project`. A canary session (asked to quote every instruction file it was given) showed that flag alone still loads `~/.claude/CLAUDE.md`. Starting from `playground/` also loads the repo's developer `CLAUDE.md` from the parent folder, plus the git status. The runner now copies the playground outside the repo, excludes the user's `CLAUDE.md` with `claudeMdExcludes`, removes the parent session's `CLAUDE*` environment, and checks every session's init message (tools, MCP servers, subagents, cwd) before trusting it. `npm run bench -- --check-isolation` repeats the canary.
- **The second surprise:** in the copied workspace every forge call was denied. Claude Code ignores `permissions.allow` from an untrusted folder's project settings in `-p` mode (its stderr says so). The playground's permission rules are now passed with `--settings`, so the agent runs with the same rules as before, and nobody has to mark a temp folder as trusted.
- **FORGE_REGISTRY is passed in the MCP config,** not inherited. After every task the runner fingerprints the real `registry/` and stops the run if anything in it changed. It didn't change in any pilot task.
- **A ceiling effect is likely.** Both modes solved all 8 pilot tasks, and they're among the easier ones. If the full run looks the same, success rate won't separate the modes, and the differences will be in cost, time, tools built and reuse. The report shows all of those, so it can still say that honestly.

**Still open.**
- The comparison is one run per mode in one task order, and I wrote both the tasks and the expected answers. The report lists these caveats every time.
- `num_turns` from `claude -p` counts only the main session's turns. Work done in subagents doesn't show there, so it's recorded but not used.
- The full 60-task run hasn't happened yet.

**What changed.** `bench/` (new), the `bench_*` marker events and per-task series in `src/metrics.ts`, the dashboard panel, `npm run bench`, `bench:report` and `bench:tasks`, and 28 new e2e checks (106 in total).

---

## 2026-12-16: Dashboard: the log as a picture

**What happened.** Roadmap step 4. `npm run dashboard` serves one page with six panels: tool count over time, publish success rate, fix rounds per version, most used tools, gap decisions, and a per-tool timeline. The numbers come from a new pure module, `src/metrics.ts`. `scripts/stats.ts` is now a thin printer on top of it, so the two can't disagree. It has no framework, build step or chart library. Node's `http` serves the page and the charts are hand-drawn SVG, about 500 lines in one file, CSS included. That keeps it offline-safe for interviews, and anyone reviewing the repo can read all of it.

**On the real registry** (the six demo tasks): 6 active tools (7 published, 1 deprecated), 10 of 10 publish attempts succeeded, 29 of 30 calls succeeded, and 9 of 10 published versions went through on the first try. The one exception is `slugify` v3, after one review rejection. The gap panel is empty, because that run happened before gap logging existed.

**Why it mattered.**
- The charts show the demo run's weak spot more clearly than `npm run stats` did. The publish-success line is flat at 100%, and the only fix round came from the reviewer, never from a failing test. That's the "builder and tester share assumptions" problem from the demo-run entry, now visible at a glance. The benchmark should make this line move, or explain why it doesn't.
- **Changed definition: publish success now counts publish events, not unique tools.** The old `stats.ts` divided distinct published tools by (tools + failures), so a v2 publish counted for nothing. The real log has 7 tools but 10 publishes. Both give 100% today, but they'd diverge in the benchmark. Documented in the README.
- The real log can't show half the panels (no gaps, no failed publishes), so there's also a **synthetic** `dashboard/sample-log.jsonl` for demos. `--sample` puts a "SAMPLE DATA" banner on the page so it can't pass for real results. An e2e check makes sure it keeps exercising every panel.

**Still open.**
- Timeline markers overlap when a task's events land seconds apart, for example a failed publish right before the first publish. The tooltip and table view still list each event, but a benchmark run of 100 tasks may need zoom or one lane per task instead of per tool.
- Times are wall-clock, so an overnight pause stretches the time axes. For the benchmark, "after task N" will be a better x-axis than time, and `gap_reported.task_id` makes that possible.

---

## 2026-12-10: Did the meta-tool refactor show up in the graph?

**What happened.** The first Graphify report (7d1ecd9) flagged `handleMeta()` in `src/server.ts` as a hub: 18 edges, one function for all 11 meta-tools. So `server.ts` was split into one module per meta-tool (7c1d4e4), and the graph was regenerated after roadmap step 3 (698d79c), with the same exclusions.

| | Before (7d1ecd9) | After (698d79c) |
|---|---|---|
| Files / nodes / edges | 21 / 197 / 298 | 35 / 260 / 574 |
| Meta-tools as code | one `handleMeta()` node, 18 edges | 12 modules, each with its own `handle()` (2–11 edges) |
| Most connected code node | `handleMeta()` (18) | `ok()` (24), then `saveMeta()`, `logEvent()`, `requireMeta()`, `fail()` |

**Why it mattered.** Yes, the split worked as intended. Each meta-tool is now a separate node, and the graph shows what each one touches: `forge_publish`'s handler has the most edges (registry, sandbox, review gate), `forge_run`'s the fewest. The new gap check is visible too: `create_tool.ts` → `getGap()` in `report_gap.ts`. The hub didn't disappear but moved to the shared helpers, the small functions every module calls, which is expected and harmless.

**Still open.**
- Clustering doesn't give each meta-tool its own community. 9 of the 12 share "Meta-Tool Handlers & Registry I/O", because they all use the same registry functions. `create_tool` and `report_gap` sit with the registry model, and `forge_list` with the server wiring.
- The README's `forge_*` concept nodes still have no edges to the matching code modules. The graph knows about `forge_publish` the concept and `publish.ts` the module, but not that they're the same thing.
- A correction to the first graph run: `server.ts` was in the registry community, not the docs community, as said at the time.

---

## 2026-12-10: Gap logging: the agent has to say why it builds

**What happened.** In the demo runs, the most interesting part was the agent's reasoning: reuse `parse_csv` here, extend `sort_rows` there, don't build anything for task 6. That reasoning only existed in chat transcripts, so a benchmark couldn't count it. Roadmap step 3 adds `forge_report_gap`. After `forge_list`, the main agent records the task, the missing capability, the tools it considered, a reason, and one of four decisions: `build`, `extend`, `compose` or `skip`. Each is logged as a `gap_reported` event with a `gap_id`.

**Why it mattered.** A prompt rule alone would have been skipped whenever it was inconvenient, so it's enforced in code. `forge_create_tool` refuses a draft without a gap_id. A new tool needs a `build` gap. A new version of a published tool needs an `extend` gap that names that tool. A gap is valid only in the server session that reported it, and only for one tool. Fix drafts reuse the gap of the draft they replace. `compose` and `skip` unlock nothing, but they're recorded, and they're the data for "knowing when not to build". `npm run stats` now shows the decision breakdown and the share of gaps that didn't lead to a new tool.

**Still open.** Nothing in code forces a `compose` or `skip` report: when the agent reuses tools without building, the gap is only as complete as its prompt discipline. The benchmark can compare the number of tasks with the number of tasks that have gaps to measure this. No real agent run has used the new step yet.

**What changed.** `src/tools/report_gap.ts` (new), the `gap_id` check in `src/tools/create_tool.ts`, `gap_id` on `draft_created` events, the playground loop and builder instructions, `npm run stats`, and 12 new e2e checks (60 in total).

---

## 2026-12-10: rows_to_markdown_table v2: safe column order by default

**What happened.** This follows up the librarian entry's second open question. When `columns` is omitted, `rows_to_markdown_table` infers columns from row keys. But JavaScript lists integer-like keys ("2", "1") first, so a CSV header `2,1,name` rendered as `| 1 | 2 | name |`. The only protection was a note in a deprecation reason. The agent built v2 through the normal loop (run headless from `playground/`). Now, if `columns` is omitted and any key is a canonical non-negative integer string, the tool throws and asks for explicit `columns` instead of guessing. The description says so too. It published on the first try: 9 new tests plus v1's 22 as regression tests, with no fix rounds. The agent's live check on the `2,1,name` case got the new error, which shows up in the log as one intended failed call.

**Why it mattered.** A rule that lived only in prose (a deprecation note) is now enforced by the tool. It fails loudly instead of silently reordering columns. v1's 22 tests passing as regression tests showed nothing else changed.

**Still open.** The tester noted cases the spec doesn't cover: an empty-string key and `"1 "` with a trailing space. The reviewer noted the check is slightly broader than JavaScript's actual reordering: integer strings above 2^32−2 aren't reordered but now throw. That errs on the safe side.

**What changed.** The tool lives in the agent's registry, not in this repository. The code change is one regex (`/^(0|[1-9][0-9]*)$/`) and a check on the column-inference branch.

---

## 2026-12-10: Demo run results (tasks 1–6)

**What happened.** The agent ran the six tasks from `playground/tasks.md` in order, starting from an empty registry.

| Task | New tools | Improved | Reused | Fix rounds |
|---|---|---|---|---|
| 1 CSV to Markdown | 1 | 0 | 0 | 0 |
| 2 Revenue per region | 5 | 0 | 0 | 0 |
| 3 CSV to JSON | 0 | 0 | 1 | 0 |
| 4 Top 3 products | 0 | 1 | 3 | 0 |
| 5 URL slugs | 1 | 0 | 0 | 1 |
| 6 Average price | 0 | 0 | 5 | 0 |

- **Task 2:** the agent split the work into five small reusable tools (`parse_csv`, `add_computed_field`, `group_aggregate`, `sort_rows`, `rows_to_markdown_table`) instead of one task-specific tool.
- **Task 4:** instead of building a new tool, it gave `sort_rows` a v2 with an optional `limit`. v1's tests ran as regression tests.
- **Task 5** was a new domain (text), and it correctly led to a new tool, `slugify`. The reviewer rejected a draft that stripped only nonspacing combining marks, so `"a⃝b"` became `"a-b"` instead of `"ab"`. The blocking fix was one line (`\p{Mn}` → `\p{M}`).
- **Task 6** needed nothing new. Unprompted, the agent cross-checked the simple average against a units-weighted average.

**Why it mattered.** Later tasks reused earlier tools: tasks 3, 4 and 6 built nothing new. But this is **a demo, not evidence**. The six tasks were designed to overlap and all use one small CSV file. The real claim needs the benchmark (roadmap step 5): mixed domains, compared against a baseline that starts every task with an empty registry.

**Open observation.** Across 7 tools, 1 draft was rejected in review and 0 failed their tests. A likely cause: the builder and tester are the same model reading the same spec, so they share assumptions. Possible fixes are a more adversarial tester prompt, or a different model for the tester.

**What changed.** Nothing in the code yet. This entry records the baseline.

---

## 2026-12-10: Bug: forge_add_tests silently wiped tests

**What happened.** In task 5 the reviewer rejected `slugify` draft v2. The builder's fix draft v3 carried over v2's 26 tests. The tester was then asked to add tests for the clarified rules, and its call sent 9 tests. `forge_add_tests` *replaced* the draft's tests instead of adding to them, so v3 went from 26 tests to 9 with no warning. The tester said its call might have replaced the earlier tests. The main agent checked with `forge_inspect` and had all 35 re-added.

**Why it mattered.** Nothing in the server caught it. The tool had never been published, so there were no regression tests to fall back on, and it would have shipped with 9 of its 35 tests. The e2e test also never called `forge_add_tests` twice on the same draft.

**What changed** (commit `9d05ad0`):
- `forge_add_tests` appends by default and refuses duplicate test names.
- `mode: "replace"` only overwrites tests with matching names; it never deletes.
- Tests can only be deleted through `forge_remove_tests`, which needs a reason, is logged, and is available to the main agent only.
- Each draft keeps a high-water mark of its test count, carried over to fix drafts, and `forge_publish` refuses a draft below it.

---

## 2026-12-10: Librarian: first deprecation

**What happened.** On its first full sweep, `forge_find_similar` reported `csv_to_markdown_table` (task 1) as covered by `parse_csv` → `rows_to_markdown_table` (task 2). The librarian traced all 29 of the old tool's tests and found a gap: header-less CSV gets "Column 1..N" headers, which `parse_csv` v1 couldn't produce. It reported the gap instead of deprecating.

That led to `parse_csv` v2, which added `column_name_template` and passed v1's tests as regression tests. The librarian then swept again, confirmed all 29 tests were covered, and deprecated the old tool. The tool is now hidden from tool lists but still callable through `forge_run`.

**Why it mattered.** The full lifecycle happened in a real run: gap found, new version, regression tests, then deprecation.

**Open questions.**
- Should deprecation require *all* behaviour to match, or only tested behaviour? The chain is stricter than the old tool: it rejects duplicate or empty header names and text after a closing quote (`"a"b`), which the old tool accepted.
- To call the chain correctly you must always pass `columns`, because JavaScript puts integer-like object keys first and would reorder those columns. That rule existed only in the deprecation note; `rows_to_markdown_table` should be safe by default instead. *(Resolved: see the v2 entry above.)*

**What changed.** The librarian shipped in commit `be68795`. `parse_csv` v2 and the deprecation live in the agent's registry, not in this repository.

---

## 2026-12-09: Project start

tool-forge is a self-extending agent: when Claude Code lacks a tool, a builder subagent writes one, a tester subagent that never sees the code writes tests, and the tool runs in a locked-down Docker sandbox (no network, read-only filesystem) before it is published live on an MCP server. Initial skeleton in commit `0df0a0c`.
