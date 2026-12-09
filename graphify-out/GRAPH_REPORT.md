# Graph Report - tool-forge  (2026-12-10)

## Corpus Check
- Corpus is ~13,352 words - fits in a single context window. You may not need a graph.

## Summary
- 197 nodes · 298 edges · 13 communities (10 shown, 3 thin omitted)
- Extraction: 97% EXTRACTED · 3% INFERRED · 0% AMBIGUOUS · INFERRED: 10 edges (avg confidence: 0.84)
- Token cost: 91,156 input · 0 output

## Community Hubs (Navigation)
- Architecture & Roadmap Docs
- Registry Storage Layer
- Package Dependencies
- Sandbox Runner & Stats
- Similarity Heuristic Code
- End-to-End Test Script
- TypeScript Config
- Librarian & Deprecation
- Sandbox Execution API
- Testing & Definition of Done
- Playground MCP Config
- add_computed_field Tool
- group_aggregate Tool

## God Nodes (most connected - your core abstractions)
1. `handleMeta()` - 18 edges
2. `Self-extending agent loop (playground CLAUDE.md)` - 12 edges
3. `compilerOptions` - 10 edges
4. `callPublished()` - 9 edges
5. `tool-librarian subagent` - 9 edges
6. `getMeta()` - 8 edges
7. `saveMeta()` - 7 edges
8. `findSimilar()` - 7 edges
9. `tool-reviewer subagent` - 7 edges
10. `scripts` - 6 edges

## Surprising Connections (you probably didn't know these)
- `Tool code contract (default export, pure, erasable TS, throw on bad input, JSON-serializable)` --semantically_similar_to--> `Generated tools are pure functions`  [INFERRED] [semantically similar]
  playground/.claude/agents/tool-builder.md → CLAUDE.md
- `tool-forge developer guide (CLAUDE.md)` --references--> `Self-extending agent loop (playground CLAUDE.md)`  [EXTRACTED]
  CLAUDE.md → playground/CLAUDE.md
- `Self-extending agent loop (playground CLAUDE.md)` --calls--> `forge_list`  [EXTRACTED]
  playground/CLAUDE.md → README.md
- `tool-builder subagent` --calls--> `forge_create_tool`  [EXTRACTED]
  playground/.claude/agents/tool-builder.md → README.md
- `Self-extending agent loop (playground CLAUDE.md)` --calls--> `forge_reject`  [EXTRACTED]
  playground/CLAUDE.md → README.md

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Build-test-review-publish pipeline** — playground__claude_agents_tool_builder_tool_builder, playground__claude_agents_tool_tester_tool_tester, playground__claude_agents_tool_reviewer_tool_reviewer, readme_forge_publish, claude_docker_sandbox [EXTRACTED 1.00]
- **Safeguards against silent test loss** — readme_forge_add_tests, readme_forge_remove_tests, readme_test_high_water_mark, devlog_add_tests_bug [EXTRACTED 1.00]
- **Task 2 reusable CSV tool chain** — devlog_parse_csv, devlog_add_computed_field, devlog_group_aggregate, devlog_sort_rows, devlog_rows_to_markdown_table [EXTRACTED 1.00]

## Communities (13 total, 3 thin omitted)

### Community 0 - "Architecture & Roadmap Docs"
Cohesion: 0.06
Nodes (37): Benchmark (planned, bench/tasks.jsonl), Dashboard (planned, dashboard/), tool-forge developer guide (CLAUDE.md), Docker sandbox (src/sandbox.ts), Event log registry/log.jsonl, forge_report_gap (gap logging, planned), MCP server (src/server.ts), File-based registry (src/registry.ts) (+29 more)

### Community 1 - "Registry Storage Layer"
Cohesion: 0.11
Nodes (36): createDraft(), Deprecation, getCode(), getMeta(), getTests(), listTools(), LOG_FILE, logEvent() (+28 more)

### Community 2 - "Package Dependencies"
Cohesion: 0.10
Nodes (23): dependencies, @modelcontextprotocol/sdk@^1.32.2, zod@^4.6.7, description, devDependencies, tsx@^4.23.15, @types/node@^26.6.11, typescript@^7.0.2 (+15 more)

### Community 3 - "Sandbox Runner & Stats"
Cohesion: 0.10
Nodes (11): chunks, req, results, byTool, calls, deprecated, Ev, events (+3 more)

### Community 4 - "Similarity Heuristic Code"
Cohesion: 0.23
Nodes (15): Composition, Features, features(), findSimilar(), idf(), inputFields(), nameTokens(), overlap() (+7 more)

### Community 5 - "End-to-End Test Script"
Cohesion: 0.17
Nodes (8): approve(), call(), client, env, R, registry, schema, tests

### Community 6 - "TypeScript Config"
Cohesion: 0.17
Nodes (11): compilerOptions, esModuleInterop, module, moduleResolution, outDir, rootDir, skipLibCheck, strict (+3 more)

### Community 7 - "Librarian & Deprecation"
Cohesion: 0.28
Nodes (8): Similarity heuristic (src/similarity.ts), csv_to_markdown_table tool (deprecated), Open question: deprecate on all vs tested behaviour, Librarian first deprecation (csv_to_markdown_table), parse_csv tool, rows_to_markdown_table tool, rows_to_markdown_table v2 (refuses integer-like column inference), forge_find_similar

### Community 8 - "Sandbox Execution API"
Cohesion: 0.25
Nodes (4): tests, SandboxRequest, SandboxResult, TestCase

### Community 9 - "Testing & Definition of Done"
Cohesion: 0.50
Nodes (3): Test-only docker shim (no isolation), End-to-end test (scripts/e2e.ts, npm test), sandbox/runner.mjs (Node 24 type stripping)

## Knowledge Gaps
- **13 isolated node(s):** `node`, `Similarity heuristic (src/similarity.ts)`, `forge_report_gap (gap logging, planned)`, `forge_create_tool`, `forge_reject` (+8 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 88 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **3 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `@modelcontextprotocol/sdk` connect `Package Dependencies` to `Registry Storage Layer`, `End-to-End Test Script`?**
  _High betweenness centrality (0.102) - this node is a cross-community bridge._
- **What connects `node`, `Similarity heuristic (src/similarity.ts)`, `forge_report_gap (gap logging, planned)` to the rest of the system?**
  _13 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Architecture & Roadmap Docs` be split into smaller, more focused modules?**
  _Cohesion score 0.0647342995169082 - nodes in this community are weakly interconnected._
- **Why does `zod` connect `Package Dependencies` to `Registry Storage Layer`?**
  _High betweenness centrality (0.039) - this node is a cross-community bridge._
- **Should `Registry Storage Layer` be split into smaller, more focused modules?**
  _Cohesion score 0.1141025641025641 - nodes in this community are weakly interconnected._
- **Should `Package Dependencies` be split into smaller, more focused modules?**
  _Cohesion score 0.10144927536231885 - nodes in this community are weakly interconnected._
- **Should `Sandbox Runner & Stats` be split into smaller, more focused modules?**
  _Cohesion score 0.1 - nodes in this community are weakly interconnected._