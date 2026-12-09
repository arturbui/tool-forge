# tool-forge

A self-extending agent. When Claude Code hits a task it has no tool for, it gets one **built** by a builder subagent, **tested** by an independent tester subagent that never sees the code, **reviewed** by a reviewer subagent that reads the code, **verified** in a locked-down Docker sandbox, and **published** to a live MCP server. The toolset grows with every task.

What happened when a real agent used it, including bugs and open questions: [DEVLOG.md](DEVLOG.md).

```
           task
             │
     ┌───────▼────────┐   forge_list: reuse first
     │   Main agent   │──────────────────────────────┐
     │  (Claude Code) │                              │
     └──┬──────────┬──┘                              │
   spec │          │ same spec (no code)             │
 ┌──────▼─────┐ ┌──▼──────────┐                      │
 │tool-builder│ │ tool-tester │                      │
 └──────┬─────┘ └──┬──────────┘                      │
 forge_create_tool  forge_add_tests                  │
        └─────┬────┘                                 │
       ┌──────▼──────┐  forge_inspect + forge_review │
       │tool-reviewer│──► rejected ──► notes back to builder
       └──────┬──────┘                               │
          approved                                   │
        forge_publish ──► Docker sandbox ──► pass ──► new MCP tool ──► task done
                          (no network,     fail ──► report back to builder (max 3 rounds)
                           read-only FS)

 every 3 new tools, or when overlap is noticed:
       ┌──────────────┐  forge_find_similar ──► leads (similar pairs, A→B compositions)
       │tool-librarian│  forge_inspect      ──► do the replacements cover the old tool's tests?
       └──────────────┘  forge_deprecate    ──► yes: hidden, still callable via forge_run
                                                no:  report the gap, builder ships a new version
```

## Setup (Windows, PowerShell)

Requirements: Node.js 22+, Docker Desktop (running), Claude Code.

```powershell
npm install
npm run build            # compiles the MCP server to dist/
npm run sandbox:build    # builds the tool-forge-sandbox Docker image
npm run smoke            # checks the sandbox: expect 3/4 tests, result 42, network blocked
npm test                 # end-to-end test through a real MCP client: expect "All 48 checks passed"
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

## How it fits together

| Part | What it does |
|---|---|
| `src/server.ts` | MCP server, wiring and dispatch only. Exposes the meta-tools plus every published, non-deprecated tool under its own name, and sends `tools/list_changed` when a tool goes live or is deprecated. |
| `src/tools/` | One module per meta-tool (`forge_list`, `forge_inspect`, `forge_create_tool`, `forge_add_tests`, `forge_remove_tests`, `forge_review`, `forge_publish`, `forge_reject`, `forge_find_similar`, `forge_deprecate`, `forge_run`), each exporting its definition and handler. `index.ts` registers them; `shared.ts` holds the common helpers. |
| `src/registry.ts` | Stores tools in `registry/<name>/v<N>/` (code + tests) with `meta.json`, and appends every event to `registry/log.jsonl`. |
| `src/similarity.ts` | The overlap heuristic behind `forge_find_similar`: names, descriptions and input fields, no embeddings. |
| `src/sandbox.ts` | Runs generated code in a throwaway container: `--network none`, read-only filesystem, 256 MB RAM, 0.5 CPU, 64 processes, all capabilities dropped, 30 s timeout. |
| `sandbox/runner.mjs` | Runs inside the container. Loads the TypeScript tool (Node 24 strips types natively) and runs tests or a single call. |
| `playground/` | Where Claude Code runs as the agent. `CLAUDE.md` holds the loop, `.claude/agents/` holds the four subagents (builder, tester, reviewer, librarian), and `.claude/settings.json` denies Bash/Write/Edit so it *has* to grow tools instead of cheating. |

Design choices worth talking about in an interview:

- **Independent testing.** The tester's tool list doesn't include `forge_inspect`, so it can't read the code. It tests the spec, not the implementation.
- **Mandatory code review.** `forge_publish` refuses a draft without an approved `forge_review`. The review belongs to one draft version, and a version's code never changes, so every fix needs a fresh review. The server only accepts a review of a draft that `forge_inspect` has shown, so a verdict can't be recorded without reading the code. The reviewer checks for hidden I/O and sandbox-escape attempts, overfitting to examples, spec violations, and duplicates of existing tools. It has no `forge_create_tool`, so it judges code but can't write it.
- **A librarian against tool sprawl.** A self-extending agent tends to build near-duplicates: `csv_to_markdown_table` after `parse_csv` and `rows_to_markdown_table` already existed. `forge_find_similar` scores pairs on names, descriptions and input fields. Words many tools share (like `rows`) weigh less, and matching inputs only count when the names or descriptions overlap too, since "takes `{ text }`" alone doesn't mean "same job". It also finds **compositions**: a tool whose name is covered by two others, where the first takes the same inputs and returns what the second takes. The librarian treats these as leads. It deprecates only when the replacements cover every one of the old tool's tests, otherwise it reports the gap. Deprecated tools are hidden from tool lists but stay callable through `forge_run`, so old logs keep their meaning, and `forge_deprecate` refuses replacements that are missing, unpublished or deprecated themselves. `forge_publish` says when 3 new tools have been published since the last full sweep, so the "every 3 tools" rule comes from the server, not the agent's memory.
- **Regression tests.** Publishing v2 also runs v1's tests, so improving a tool can't silently break it.
- **Tests carry over** when the builder submits a fix, so the fix loop is: report → new draft → publish again.
- **Tests can't vanish silently.** `forge_add_tests` appends by default and refuses a test name the draft already has. `mode: "replace"` overwrites tests with the same names (to correct a wrong test) and never deletes any. Every reply states the result ("Draft v3 now has 26 tests (2 added, 0 replaced)") and lists the test names. Deleting tests is a separate meta-tool, `forge_remove_tests {name, test_names, reason}`, which logs the reason. It isn't in any subagent's tool list (an e2e check enforces this), so only the main agent can drop tests, never the tester whose tests they are. Each draft keeps a high-water mark of its test count, carried over to fix drafts. Only `forge_remove_tests` lowers it, and `forge_publish` refuses a draft that has fewer tests than that. This came from a real run: a second tester call used to overwrite the draft's tests and silently deleted 26 of them.
- **Everything is logged** to `log.jsonl`, which gives you the data for charts like "tools over time" and "publish success rate".

## Event log

Every event is one JSON line in `registry/log.jsonl` with `ts` and `event`, plus:

| Event | Fields |
|---|---|
| `draft_created` | `tool`, `version` |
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
3. **Gap logging:** `forge_report_gap`, so the agent records why it did or didn't build a tool.
4. **Dashboard:** a web page reading `log.jsonl` that shows tools appearing, failing and being used over time.
5. **Benchmark:** 50 to 100 tasks run from zero tools, measuring success rate and tool count as the run progresses. That's your headline result.
