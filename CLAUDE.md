# tool-forge: developer guide

This file is for **developing** tool-forge. The agent that *uses* tool-forge runs in `playground/` and has its own `CLAUDE.md`; don't confuse the two. Never run the agent loop from the project root.

## What this project is

A self-extending agent. Claude Code (in `playground/`) gets new MCP tools built by a builder subagent, tested by an independent tester subagent that can't see the code, verified in a Docker sandbox, and published live. Goal: a portfolio project for AI engineering roles, with a measurable headline result ("started with 0 tools, after N tasks had X, success rate went from A% to B%").

## Commands

- `npm run build`: compile `src/` to `dist/` (TypeScript 7, `tsc`)
- `npm run sandbox:build`: build the `tool-forge-sandbox` Docker image (rerun after editing `sandbox/`)
- `npm run smoke`: quick sandbox check without the MCP server
- `npm test`: build, then run the end-to-end test (`scripts/e2e.ts`) through a real MCP client against a throwaway registry. **Run this after every change.** It must end with "All N checks passed".
- `npm run stats`: summarize `registry/log.jsonl`
- `npm run dashboard`: serve the dashboard at http://127.0.0.1:4321/ (`-- --sample` for synthetic demo data, `-- --port N`)
- `npm run bench -- --mode learning|baseline --run NAME [--limit N]`: run the benchmark (calls Claude, costs money; `--check-isolation` first). `npm run bench:report` writes the Markdown report. `npm run bench:tasks` regenerates `bench/tasks.jsonl` and `bench/data/`.

## Architecture

- `src/server.ts`: MCP server (low-level `Server` class, not `McpServer`, because tools are registered dynamically with raw JSON Schema). It only wires MCP and dispatches: each `forge_*` meta-tool lives in its own module in `src/tools/` (exporting `definition` and `handle`), registered in `src/tools/index.ts`, with shared helpers in `src/tools/shared.ts`. Every published tool is exposed under its own name. Sends `notifications/tools/list_changed` on publish and deprecation.
- Adding a meta-tool: create `src/tools/<name>.ts`, add it to `META_TOOLS` in `src/tools/index.ts` (array order is the `tools/list` order), and add e2e checks.
- `src/similarity.ts`: the `forge_find_similar` heuristic (pure functions, no I/O).
- `src/metrics.ts`: log-to-metrics logic (pure, no I/O), used by `scripts/stats.ts` and the dashboard. New events or fields that should show up in charts go here first.
- `dashboard/`: `server.ts` serves only `/` and `/api/metrics` (everything else 404s, no file paths from URLs), `index.html` is a single dependency-free page, `sample-log.jsonl` is synthetic demo data (regenerate with `dashboard/make-sample-log.ts`; e2e checks it still exercises every panel).
- `src/registry.ts`: file-based registry. `registry/<name>/meta.json` plus `registry/<name>/v<N>/{tool.ts,tests.json}`. Append-only event log in `registry/log.jsonl`. Location is overridable with `FORGE_REGISTRY`.
- `src/sandbox.ts`: spawns `docker run` with `--network none --read-only --cap-drop ALL`, memory/CPU/pids limits, and a timeout that kills the container. Code and input go in over stdin; the result comes back on a stdout line prefixed `__FORGE_RESULT__`.
- `sandbox/runner.mjs`: runs inside the container on Node 24, which strips TypeScript types natively.
- `playground/`: the agent's world. `.claude/agents/tool-builder.md`, `tool-tester.md`, `tool-reviewer.md` and `tool-librarian.md` are the subagents. The tester's tool list deliberately excludes `forge_inspect`; only the reviewer has `forge_review`, and it has no `forge_create_tool`; among the subagents, only the librarian has `forge_deprecate`; none has `forge_report_gap` or `forge_remove_tests` (main agent only). `.claude/settings.json` denies Bash/Write/Edit so the agent must build tools.
- `bench/`: the benchmark. `make-tasks.ts` generates `tasks.jsonl` and `data/` (expected answers computed, never typed). `run.ts` runs tasks headless from a copy of `playground/` outside the repo (so the repo's and the user's `CLAUDE.md` can't leak in), with its own `FORGE_REGISTRY` per run under `bench/runs/` (git-ignored), and refuses the real `registry/`. Pure, tested parts are in `bench/lib/`: `grade.ts`, `invoke.ts` (CLI flags, env cleaning, init-message isolation check), `report.ts`. The runner writes `bench_*` marker events into the run's log for the dashboard's per-task panel.
- `graphify-out/`: a Graphify knowledge graph of this repo (`graph.html` to browse, `GRAPH_REPORT.md` for the summary, `graph.json` for queries; built excluding `node_modules`, `dist` and `registry`). It is regenerated after each roadmap step, so it may be slightly behind the code: trust the code when they disagree.

## Rules for changing code

- **Never write to stdout in `src/`.** stdout is the MCP protocol channel; log with `console.error`.
- TypeScript 7 needs `"types": ["node"]` in `tsconfig.json`; keep it.
- ESM with `NodeNext`: relative imports need the `.js` extension (`./registry.js`).
- Generated tools must stay pure functions (no network, no disk). Network access, if ever added, must be a per-tool permission approved by a reviewer and enforced by the sandbox, not by prompt text.
- Security is enforced in code (sandbox flags, tool lists in subagent frontmatter, name validation), never only in prompts.
- Keep the event log backward compatible: add fields, don't rename them. The dashboard and benchmark read it.
- When you add a feature, add checks for it to `scripts/e2e.ts`.

## Developer environment

- Windows, PowerShell, VS Code, Docker Desktop, Node 22+.
- If Docker isn't available (for example in a cloud session), `npm test` can run against a test-only shim that runs `sandbox/runner.mjs` directly with **no isolation**. On Linux/macOS: make an executable `docker` script that runs `exec node <repo>/sandbox/runner.mjs` when its first argument is `run`, and put it first on `PATH`. Only use this for our own test code, never for tools an agent generated.

## Roadmap (do these in order, one per session)

1. ~~**Reviewer subagent**~~ (done) (`playground/.claude/agents/tool-reviewer.md`). Reads the draft with `forge_inspect` and checks for security problems, hidden I/O attempts, overfitting to examples, and whether the tool duplicates an existing one. Add `forge_review {name, approved, notes}`; `forge_publish` must require an approved review for the current draft. Log `reviewed` events.
2. ~~**Librarian.**~~ (done) A `forge_find_similar` meta-tool (start simple: name and description similarity) plus a librarian subagent that proposes merging or generalizing near-duplicates. Merging creates a new version of the surviving tool and deprecates the others (new status `deprecated`, hidden from the tool list, still callable for old logs).
3. ~~**Gap logging.**~~ (done) A `forge_report_gap {task, missing_capability, decision: "build" | "extend" | "compose" | "skip", tools_considered, reason, task_id?}` meta-tool so the main agent records why it did or didn't build a tool; `forge_create_tool` requires a matching `gap_id`. This is the data for "knowing when not to build".
4. ~~**Dashboard.**~~ (done) A small web app (`dashboard/`) that reads `registry/log.jsonl` and shows: tool count over time, publish success rate, fix rounds per tool, most-used tools, and a timeline of tool births and rejections. This is the demo for interviews.
5. ~~**Benchmark.**~~ (done) `bench/tasks.jsonl` with 50 to 100 tasks of mixed difficulty and overlapping needs, a runner that feeds them to Claude Code headless (`claude -p` from `playground/`), and a report: success rate and tool count after every 10 tasks, compared with a baseline run where the registry is reset before each task.

## Definition of done for any change

`npm test` passes, the README matches the behaviour, and the new events (if any) are documented in the README.
