# tool-forge

A self-extending agent. When Claude Code hits a task it has no tool for, it gets one **built** by a builder subagent, **tested** by an independent tester subagent that never sees the code, **reviewed** by a reviewer subagent that reads the code, **verified** in a locked-down Docker sandbox, and **published** to a live MCP server. The toolset grows with every task.

What happened when a real agent used it, including bugs and open questions: [DEVLOG.md](DEVLOG.md).

```
           task
             â”‚
     â”Œâ”€â”€â”€â”€â”€â”€â”€â–¼â”€â”€â”€â”€â”€â”€â”€â”€â”   forge_list: reuse first, then forge_report_gap
     â”‚   Main agent   â”‚â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
     â”‚  (Claude Code) â”‚                              â”‚
     â””â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”˜                              â”‚
   spec â”‚          â”‚ same spec (no code)             â”‚
 +gap_idâ”‚          â”‚                                 â”‚
 â”Œâ”€â”€â”€â”€â”€â”€â–¼â”€â”€â”€â”€â”€â” â”Œâ”€â”€â–¼â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”                      â”‚
 â”‚tool-builderâ”‚ â”‚ tool-tester â”‚                      â”‚
 â””â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”˜ â””â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜                      â”‚
 forge_create_tool  forge_add_tests                  â”‚
        â””â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”˜                                 â”‚
       â”Œâ”€â”€â”€â”€â”€â”€â–¼â”€â”€â”€â”€â”€â”€â”  forge_inspect + forge_review â”‚
       â”‚tool-reviewerâ”‚â”€â”€â–º rejected â”€â”€â–º notes back to builder
       â””â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”˜                               â”‚
          approved                                   â”‚
        forge_publish â”€â”€â–º Docker sandbox â”€â”€â–º pass â”€â”€â–º new MCP tool â”€â”€â–º task done
                          (no network,     fail â”€â”€â–º report back to builder (max 3 rounds)
                           read-only FS)

 every 3 new tools, or when overlap is noticed:
       â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”  forge_find_similar â”€â”€â–º leads (similar pairs, Aâ†’B compositions)
       â”‚tool-librarianâ”‚  forge_inspect      â”€â”€â–º do the replacements cover the old tool's tests?
       â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜  forge_deprecate    â”€â”€â–º yes: hidden, still callable via forge_run
                                                no:  report the gap, builder ships a new version
```

## Setup (Windows, PowerShell)

Requirements: Node.js 22+, Docker Desktop (running), Claude Code.

```powershell
npm install
npm run build            # compiles the MCP server to dist/
npm run sandbox:build    # builds the tool-forge-sandbox Docker image
npm run smoke            # checks the sandbox: expect 3/4 tests, result 42, network blocked
npm test                 # end-to-end test through a real MCP client: expect "All 78 checks passed"
```

## Run the agent

```powershell
cd playground
claude
```

Approve the `forge` MCP server when asked, then give it the first task from `playground/tasks.md`. Between tasks, from the project root:

```powershell
npm run stats
```

Besides tools, reviews and calls, it shows the gap decisions (build / extend / compose / skip) and the share of gaps that didn't lead to a new tool.

## Dashboard

```powershell
npm run dashboard                 # reads registry/log.jsonl, prints http://127.0.0.1:4321/
npm run dashboard -- --sample     # synthetic demo data, with a "SAMPLE DATA" banner
npm run dashboard -- --port 5000  # another port (or set PORT)
```

To point it at another registry, such as a benchmark run, set `FORGE_REGISTRY` first, the same as for the server and `npm run stats`:

```powershell
$env:FORGE_REGISTRY = "bench\runs\run-1"; npm run dashboard
```

It's one HTML page served by Node's built-in `http` module. There's no framework, no build step, no new dependency and no CDN, so it works offline. The server listens on `127.0.0.1` only and answers exactly two routes, `/` (the page) and `/api/metrics` (the computed numbers). Any other path or method gets a 404, and no part of the URL is ever used as a file path. The page re-reads the log every 4 seconds, so you can leave it open during a run. It only reads the log and never writes to it. The numbers come from `src/metrics.ts`, which `npm run stats` uses too.

What each panel shows:

| Panel | Meaning |
|---|---|
| Tiles | Active tools (published, minus deprecated), publish success, share of tool calls that succeeded, and share of gaps that didn't need a new tool. |
| Tool count over time | Active tools as a step line. A tool's first publish adds one and a deprecation (grey square) takes one away. New versions don't change the count. |
| Publish success rate | The running share of publish attempts that passed every test, one point per attempt. A red âœ• marks a failed attempt. |
| Fix rounds per version, published or abandoned | For each published version, the review rejections plus failed publishes since that tool's previous publish. A tool with fix rounds but no publish (abandoned, or still in progress) is listed as "not published". The headline counts published versions that needed no fix round. Only versions that needed a fix are drawn. |
| Most used tools | `call` events per tool, split into succeeded and failed, with each tool's success rate. Deprecated tools are labelled. |
| Gap decisions | The `gap_reported` decisions as one bar (build / extend / compose / skip). A gap "led to a new tool" if a draft it justified, or a fix draft reusing it, was published as a brand-new tool. Logs from before gap logging show an empty state instead. |
| Timeline | One row per tool, in order of its first draft. Dotted line: drafts before the first publish. Solid line: from first publish to deprecation, or to the end of the log. Markers: first publish, new version, review rejection, failed publish, draft closed unpublished, deprecation. Shapes differ as well as colours. |

Every panel has a "Show as table" view and hover tooltips. The header shows the log path relative to the project root (`registry/log.jsonl`), or only its last folder and file name for a log elsewhere, so screenshots don't show your user name. The page follows the system light/dark setting.

**How the numbers are defined.**
- **Publish success** counts *publish events*: `published / (published + publish_failed)`, over every version. Re-publishing a tool as v2 counts as another success. Before the dashboard, `npm run stats` divided unique tools by (tools + failures). The two differ once tools get new versions.
- A tool's **birth** is its `published` event with `new_tool: true`. Older events have no `new_tool`, so the first `published` of a tool counts as its birth instead.
- **Old and partial logs:** lines that aren't valid JSON or lack `ts`/`event` are skipped and counted, and the page says how many. Unknown events are ignored. A missing or empty log shows an empty dashboard with a note. A log that starts mid-run, with a tool's first appearance being a `new_tool: false` publish, still counts that tool as active.

**Sample data.** `dashboard/sample-log.jsonl` is synthetic. None of it happened. It exists so every panel has something to show in a demo: all four gap decisions, failed publishes, rejected reviews, an abandoned tool, and a deprecation that closes an open draft. With `--sample` the page shows a yellow "SAMPLE DATA" banner and the tab title starts with "SAMPLE". Regenerate it with `npx tsx dashboard/make-sample-log.ts`.

## How it fits together

| Part | What it does |
|---|---|
| `src/server.ts` | MCP server, wiring and dispatch only. Exposes the meta-tools plus every published, non-deprecated tool under its own name, and sends `tools/list_changed` when a tool goes live or is deprecated. |
| `src/tools/` | One module per meta-tool (`forge_list`, `forge_report_gap`, `forge_inspect`, `forge_create_tool`, `forge_add_tests`, `forge_remove_tests`, `forge_review`, `forge_publish`, `forge_reject`, `forge_find_similar`, `forge_deprecate`, `forge_run`), each exporting its definition and handler. `index.ts` registers them; `shared.ts` holds the common helpers. |
| `src/registry.ts` | Stores tools in `registry/<name>/v<N>/` (code + tests) with `meta.json`, and appends every event to `registry/log.jsonl`. |
| `src/metrics.ts` | Pure log-to-metrics logic (`parseLog`, `computeMetrics`), shared by the dashboard and `npm run stats`. No I/O. |
| `dashboard/` | `start.ts` (CLI), `server.ts` (two fixed routes), `index.html` (the page, hand-drawn SVG charts), `sample-log.jsonl` and its generator. |
| `src/similarity.ts` | The overlap heuristic behind `forge_find_similar`: names, descriptions and input fields, no embeddings. |
| `src/sandbox.ts` | Runs generated code in a throwaway container: `--network none`, read-only filesystem, 256 MB RAM, 0.5 CPU, 64 processes, all capabilities dropped, 30 s timeout. |
| `sandbox/runner.mjs` | Runs inside the container. Loads the TypeScript tool (Node 24 strips types natively) and runs tests or a single call. |
| `playground/` | Where Claude Code runs as the agent. `CLAUDE.md` holds the loop, `.claude/agents/` holds the four subagents (builder, tester, reviewer, librarian), and `.claude/settings.json` denies Bash/Write/Edit so it *has* to grow tools instead of cheating. |

Design choices worth talking about in an interview:

- **Independent testing.** The tester's tool list doesn't include `forge_inspect`, so it can't read the code. It tests the spec, not the implementation.
- **Mandatory code review.** `forge_publish` refuses a draft without an approved `forge_review`. The review belongs to one draft version, and a version's code never changes, so every fix needs a fresh review. The server only accepts a review of a draft that `forge_inspect` has shown, so a verdict can't be recorded without reading the code. The reviewer checks for hidden I/O and sandbox-escape attempts, overfitting to examples, spec violations, and duplicates of existing tools. It has no `forge_create_tool`, so it judges code but can't write it.
- **A librarian against tool sprawl.** A self-extending agent tends to build near-duplicates: `csv_to_markdown_table` after `parse_csv` and `rows_to_markdown_table` already existed. `forge_find_similar` scores pairs on names, descriptions and input fields. Words many tools share (like `rows`) weigh less, and matching inputs only count when the names or descriptions overlap too, since "takes `{ text }`" alone doesn't mean "same job". It also finds **compositions**: a tool whose name is covered by two others, where the first takes the same inputs and returns what the second takes. The librarian treats these as leads. It deprecates only when the replacements cover every one of the old tool's tests, otherwise it reports the gap. Deprecated tools are hidden from tool lists but stay callable through `forge_run`, so old logs keep their meaning, and `forge_deprecate` refuses replacements that are missing, unpublished or deprecated themselves. `forge_publish` says when 3 new tools have been published since the last full sweep, so the "every 3 tools" rule comes from the server, not the agent's memory.
- **Regression tests.** Publishing v2 also runs v1's tests, so improving a tool can't silently break it.
- **Tests carry over** when the builder submits a fix, so the fix loop is: report â†’ new draft â†’ publish again.
- **Tests can't vanish silently.** `forge_add_tests` appends by default and refuses a test name the draft already has. `mode: "replace"` overwrites tests with the same names (to correct a wrong test) and never deletes any. Every reply states the result ("Draft v3 now has 26 tests (2 added, 0 replaced)") and lists the test names. Deleting tests is a separate meta-tool, `forge_remove_tests {name, test_names, reason}`, which logs the reason. It isn't in any subagent's tool list (an e2e check enforces this), so only the main agent can drop tests, never the tester whose tests they are. Each draft keeps a high-water mark of its test count, carried over to fix drafts. Only `forge_remove_tests` lowers it, and `forge_publish` refuses a draft that has fewer tests than that. This came from a real run: a second tester call used to overwrite the draft's tests and silently deleted 26 of them.
- **Decisions are recorded, including not building.** After `forge_list`, the main agent calls `forge_report_gap {task, missing_capability, decision, tools_considered, reason, task_id?}` with `build` (new tool), `extend` (new version), `compose` (chain existing tools) or `skip` (no tool, or not worth one). The server enforces this: `forge_create_tool` needs a `gap_id`. A new tool needs a `build` gap, and a new version of a published tool needs an `extend` gap that lists that tool in `tools_considered`. A gap is only valid in the server session that reported it and belongs to the first tool that uses it. Fix drafts reuse the gap of the draft they replace, even after a restart, since the draft stores it. `compose` and `skip` don't unlock anything, but they're logged, so the benchmark can measure "knowing when not to build". Only the main agent has `forge_report_gap`; no subagent can call it (an e2e check enforces this).
- **Everything is logged** to `log.jsonl`, which gives you the data for charts like "tools over time" and "publish success rate".

## Event log

Every event is one JSON line in `registry/log.jsonl` with `ts` and `event`, plus:

| Event | Fields |
|---|---|
| `gap_reported` | `gap_id`, `task`, `missing_capability`, `decision` (`"build"`, `"extend"`, `"compose"` or `"skip"`), `tools_considered` (array), `reason`, `task_id` (only when given) |
| `draft_created` | `tool`, `version`, `gap_id` (the gap that justified it; older logs don't have it) |
| `tests_added` | `tool`, `version`, `count` (tests in this call), `mode` (`"append"` or `"replace"`), `total`, `added`, `replaced` (counts), `replaced_names` (only when tests were overwritten) |
| `tests_removed` | `tool`, `version`, `before`, `after` (counts), `removed` (test names), `reason`. Logged by `forge_remove_tests`. |
| `reviewed` | `tool`, `version`, `approved` (boolean), `notes` |
| `publish_failed` | `tool`, `version`, `passed`, `total`, `error` |
| `published` | `tool`, `version`, `tests`, `new_tool` (boolean: first published version of this tool) |
| `rejected` | `tool`, `version`, `reason` (`"tool deprecated"` when deprecation closes an open draft) |
| `similarity_checked` | `scope` (`"all"` for a full sweep, else the tool name), `pairs`, `compositions` (counts) |
| `deprecated` | `tool`, `version`, `by` (self-reported, e.g. `"tool-librarian"`), `reason`, `replaced_by` (array) |
| `call` | `tool`, `version`, `ok`, `error`, `deprecated` (only present, as `true`, when a deprecated tool is called) |

Events written before a field existed simply lack it: `published` events from before the librarian have no `new_tool`, and older `tests_added` events have only `count` (back then every call replaced the draft's tests).

## Notes

- If a newly published tool doesn't appear in Claude Code's tool list right away, the agent can call it through `forge_run`. That's in `CLAUDE.md`.
- Tools are pure functions on purpose: no network, no disk. Allowing network access later should be a per-tool permission that a reviewer approves.
- `registry/` is git-ignored. Delete it to start the agent from zero tools.

## Next steps (in order)

1. ~~**Reviewer subagent**~~: done (see `tool-reviewer`).
2. ~~**Librarian**~~: done (see `tool-librarian`, `forge_find_similar`, `forge_deprecate`).
3. ~~**Gap logging**~~: done (see `forge_report_gap`).
4. ~~**Dashboard**~~: done (see `npm run dashboard`).
5. **Benchmark:** 50 to 100 tasks run from zero tools, measuring success rate and tool count as the run progresses. That's your headline result.
