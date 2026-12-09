# Graph Report - tool-forge  (2026-12-10)

## Corpus Check
- Corpus is ~16,242 words - fits in a single context window. You may not need a graph.

## Summary
- 260 nodes · 574 edges · 11 communities (8 shown, 3 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 21 edges (avg confidence: 0.87)
- Token cost: 91,269 input · 0 output

## Community Hubs (Navigation)
- Architecture, Roadmap & Devlog
- Meta-Tool Handlers & Registry I/O
- Sandbox Runner & E2E Test
- Registry Model & Gap Enforcement
- Package Dependencies
- Similarity Heuristic Code
- MCP Server Wiring
- TypeScript Config
- Playground MCP Config
- Demo Tasks & Sales Data

## God Nodes (most connected - your core abstractions)
1. `ok()` - 24 edges
2. `saveMeta()` - 22 edges
3. `logEvent()` - 21 edges
4. `requireMeta()` - 19 edges
5. `fail()` - 17 edges
6. `zod` - 13 edges
7. `Reply` - 13 edges
8. `ToolDefinition` - 13 edges
9. `getTests()` - 12 edges
10. `Name` - 12 edges

## Surprising Connections (you probably didn't know these)
- `Agent Task Loop` --semantically_similar_to--> `Build-Test-Review-Verify-Publish Pipeline`  [INFERRED] [semantically similar]
  playground/CLAUDE.md → README.md
- `Builder Code Contract` --implements--> `Generated Tools Must Be Pure Functions`  [INFERRED]
  playground/.claude/agents/tool-builder.md → CLAUDE.md
- `tool-librarian subagent` --calls--> `forge_deprecate`  [EXTRACTED]
  playground/.claude/agents/tool-librarian.md → README.md
- `Agent Task Loop` --references--> `Librarian (roadmap step 2)`  [INFERRED]
  playground/CLAUDE.md → CLAUDE.md
- `Prefer Reuse Over Building` --conceptually_related_to--> `Decisions Recorded, Including Not Building`  [INFERRED]
  playground/CLAUDE.md → README.md

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Tool lifecycle meta-tools (gap, draft, test, review, publish)** — readme_forge_report_gap, readme_forge_create_tool, readme_forge_add_tests, readme_forge_review, readme_forge_publish [EXTRACTED 1.00]
- **Librarian deprecation lifecycle (csv_to_markdown_table replaced by parse_csv chain)** — devlog_csv_to_markdown_table, devlog_parse_csv, devlog_rows_to_markdown_table, readme_forge_find_similar, readme_forge_deprecate [EXTRACTED 1.00]
- **Safeguards enforced in code rather than prompts** — claude_security_enforced_in_code, readme_mandatory_code_review, readme_tests_cant_vanish, readme_decisions_recorded, readme_independent_testing [INFERRED 0.85]

## Communities (11 total, 3 thin omitted)

### Community 0 - "Architecture, Roadmap & Devlog"
Cohesion: 0.05
Nodes (48): Benchmark (roadmap step 5), Dashboard (roadmap step 4), Docker Sandbox Isolation, Test-Only Docker Shim (no isolation), File-Based Registry and Event Log, Gap Logging (roadmap step 3), Graphify Knowledge Graph (graphify-out), Librarian (roadmap step 2) (+40 more)

### Community 1 - "Meta-Tool Handlers & Registry I/O"
Cohesion: 0.15
Nodes (39): zod, getCode(), getTests(), logEvent(), readLog(), saveMeta(), saveTests(), writeJson() (+31 more)

### Community 2 - "Sandbox Runner & E2E Test"
Cohesion: 0.06
Nodes (25): chunks, req, results, approve(), call(), client, env, gap() (+17 more)

### Community 3 - "Registry Model & Gap Enforcement"
Cohesion: 0.09
Nodes (27): tests, createDraft(), Deprecation, getMeta(), LOG_FILE, NAME_RE, readJson(), Review (+19 more)

### Community 4 - "Package Dependencies"
Cohesion: 0.10
Nodes (22): dependencies, @modelcontextprotocol/sdk@^1.32.2, zod@^4.6.7, description, devDependencies, tsx@^4.23.15, @types/node@^26.6.11, typescript@^7.0.2 (+14 more)

### Community 5 - "Similarity Heuristic Code"
Cohesion: 0.23
Nodes (15): Composition, Features, features(), findSimilar(), idf(), inputFields(), nameTokens(), overlap() (+7 more)

### Community 6 - "MCP Server Wiring"
Cohesion: 0.20
Nodes (9): listTools(), ctx, server, similarityProfiles(), META_BY_NAME, META_TOOLS, definition, handle() (+1 more)

### Community 7 - "TypeScript Config"
Cohesion: 0.17
Nodes (11): compilerOptions, esModuleInterop, module, moduleResolution, outDir, rootDir, skipLibCheck, strict (+3 more)

## Knowledge Gaps
- **5 isolated node(s):** `node`, `Demo tasks (6 overlapping tasks on data/sales.csv)`, `data/sales.csv`, `Graphify Knowledge Graph (graphify-out)`, `wordCount example tool`
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 96 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **3 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `zod` connect `Meta-Tool Handlers & Registry I/O` to `Registry Model & Gap Enforcement`, `Package Dependencies`, `MCP Server Wiring`?**
  _High betweenness centrality (0.073) - this node is a cross-community bridge._
- **What connects `node`, `Demo tasks (6 overlapping tasks on data/sales.csv)`, `data/sales.csv` to the rest of the system?**
  _5 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Architecture, Roadmap & Devlog` be split into smaller, more focused modules?**
  _Cohesion score 0.05325140809011777 - nodes in this community are weakly interconnected._
- **Why does `@modelcontextprotocol/sdk` connect `Package Dependencies` to `Sandbox Runner & E2E Test`, `MCP Server Wiring`?**
  _High betweenness centrality (0.040) - this node is a cross-community bridge._
- **Should `Sandbox Runner & E2E Test` be split into smaller, more focused modules?**
  _Cohesion score 0.05668016194331984 - nodes in this community are weakly interconnected._
- **Should `Registry Model & Gap Enforcement` be split into smaller, more focused modules?**
  _Cohesion score 0.08571428571428572 - nodes in this community are weakly interconnected._
- **Should `Package Dependencies` be split into smaller, more focused modules?**
  _Cohesion score 0.10276679841897234 - nodes in this community are weakly interconnected._