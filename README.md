# tool-forge

A self-extending agent. When Claude Code hits a task it has no tool for, it gets one **built** by a builder subagent, **tested** by an independent tester subagent that never sees the code, **reviewed** by a reviewer subagent that reads the code, **verified** in a locked-down Docker sandbox, and **published** to a live MCP server. The toolset grows with every task.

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
```

## Setup (Windows, PowerShell)

Requirements: Node.js 22+, Docker Desktop (running), Claude Code.

```powershell
npm install
npm run build            # compiles the MCP server to dist/
npm run sandbox:build    # builds the tool-forge-sandbox Docker image
npm run smoke            # checks the sandbox: expect 3/4 tests, result 42, network blocked
npm test                 # end-to-end test through a real MCP client: expect "All 23 checks passed"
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
| `src/server.ts` | MCP server. Meta-tools (`forge_list`, `forge_inspect`, `forge_create_tool`, `forge_add_tests`, `forge_review`, `forge_publish`, `forge_reject`, `forge_run`) plus every published tool, exposed under its own name. Sends `tools/list_changed` when a tool goes live. |
| `src/registry.ts` | Stores tools in `registry/<name>/v<N>/` (code + tests) with `meta.json`, and appends every event to `registry/log.jsonl`. |
| `src/sandbox.ts` | Runs generated code in a throwaway container: `--network none`, read-only filesystem, 256 MB RAM, 0.5 CPU, 64 processes, all capabilities dropped, 30 s timeout. |
| `sandbox/runner.mjs` | Runs inside the container. Loads the TypeScript tool (Node 24 strips types natively) and runs tests or a single call. |
| `playground/` | Where Claude Code runs as the agent. `CLAUDE.md` holds the loop, `.claude/agents/` holds the three subagents (builder, tester, reviewer), and `.claude/settings.json` denies Bash/Write/Edit so it *has* to grow tools instead of cheating. |

Design choices worth talking about in an interview:

- **Independent testing.** The tester's tool list doesn't include `forge_inspect`, so it can't read the code. It tests the spec, not the implementation.
- **Mandatory code review.** `forge_publish` refuses a draft without an approved `forge_review`. The review belongs to one draft version, and a version's code never changes, so every fix needs a fresh review. The server only accepts a review of a draft that `forge_inspect` has shown, so a verdict can't be recorded without reading the code. The reviewer checks for hidden I/O and sandbox-escape attempts, overfitting to examples, spec violations, and duplicates of existing tools. It has no `forge_create_tool`, so it judges code but can't write it.
- **Regression tests.** Publishing v2 also runs v1's tests, so improving a tool can't silently break it.
- **Tests carry over** when the builder submits a fix, so the fix loop is: report → new draft → publish again.
- **Everything is logged** to `log.jsonl`, which gives you the data for charts like "tools over time" and "publish success rate".

## Event log

Every event is one JSON line in `registry/log.jsonl` with `ts` and `event`, plus:

| Event | Fields |
|---|---|
| `draft_created` | `tool`, `version` |
| `tests_added` | `tool`, `version`, `count` |
| `reviewed` | `tool`, `version`, `approved` (boolean), `notes` |
| `publish_failed` | `tool`, `version`, `passed`, `total`, `error` |
| `published` | `tool`, `version`, `tests` |
| `rejected` | `tool`, `version`, `reason` |
| `call` | `tool`, `version`, `ok`, `error` |

## Notes

- If a newly published tool doesn't appear in Claude Code's tool list right away, the agent can call it through `forge_run`. That's in `CLAUDE.md`.
- Tools are pure functions on purpose: no network, no disk. Allowing network access later should be a per-tool permission that a reviewer approves.
- `registry/` is git-ignored. Delete it to start the agent from zero tools.

## Next steps (in order)

1. ~~**Reviewer subagent**~~: done (see `tool-reviewer`).
2. **Librarian:** periodically finds near-duplicate tools and merges or generalizes them.
3. **Dashboard:** a web page reading `log.jsonl` that shows tools appearing, failing and being used over time.
4. **Benchmark:** 50 to 100 tasks run from zero tools, measuring success rate and tool count as the run progresses. That's your headline result.
