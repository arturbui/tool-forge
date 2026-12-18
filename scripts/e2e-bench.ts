// Benchmark checks for npm test: the grader, the task file, how Claude is invoked, the report logic and the
// per-task metrics. All synthetic or static: nothing here calls Claude or Docker.
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { computeMetrics, type LogEvent } from "../src/metrics.js";
import { extractAnswer, grade, validateTasks, type Task } from "../bench/lib/grade.js";
import { assertSafeRegistry, buildClaudeArgs, checkInit, cleanEnv, isolationSettings, mcpConfig, taskPrompt } from "../bench/lib/invoke.js";
import { buildReport, checkpoints, headline, solvedBy, summarizeTask, totals, type TaskResult } from "../bench/lib/report.js";

type Check = (label: string, cond: boolean, detail?: string) => void;

export function benchChecks(check: Check) {
  // ---------- grader ----------
  check("bench grader: finds the last ANSWER line, through Markdown", extractAnswer("ANSWER: 1\nreport\n**ANSWER:** `[1, 2]`") === "[1, 2]"
    && extractAnswer("- ANSWER: \"x\"") === '"x"' && extractAnswer("no answer here") === null && extractAnswer(null) === null);
  const num = { expected: 17803.12, check: { type: "number" as const, tolerance: 0.006 } };
  check("bench grader: numbers within tolerance, numeric strings accepted, text refused",
    grade(num, "ANSWER: 17803.124").pass && grade(num, 'ANSWER: "17803.12"').pass && !grade(num, "ANSWER: 17803.2").pass
    && !grade(num, "ANSWER: about 17803").pass && grade(num, "nothing").reason === "no ANSWER line");
  const str = { expected: "Monday", check: { type: "string" as const, ignore_case: true } };
  check("bench grader: strings, quoted or not, case rule respected", grade(str, 'ANSWER: "monday"').pass && grade(str, "ANSWER: Monday").pass
    && !grade({ expected: "Abc", check: { type: "string" } }, 'ANSWER: "abc"').pass && !grade(str, "ANSWER: 1").pass);
  const js = { expected: { b: [1, 2.5], a: "x" }, check: { type: "json" as const, tolerance: 0.01 } };
  check("bench grader: JSON deep equality (key order free, array order strict, tolerance on numbers)",
    grade(js, 'ANSWER: {"a":"x","b":[1,2.504]}').pass && !grade(js, 'ANSWER: {"a":"x","b":[2.5,1]}').pass
    && !grade(js, 'ANSWER: {"a":"x","b":[1,2.5],"c":0}').pass && grade(js, "ANSWER: {a: x}").reason.startsWith("not valid JSON"));
  const set = { expected: ["a", "b", "b"], check: { type: "set" as const } };
  check("bench grader: sets ignore order but keep multiplicity", grade(set, 'ANSWER: ["b","a","b"]').pass && !grade(set, 'ANSWER: ["a","b"]').pass
    && !grade(set, 'ANSWER: ["a","b","c"]').pass);

  // ---------- the task file ----------
  const tasks: Task[] = readFileSync(path.join("bench", "tasks.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const problems = validateTasks(tasks, (f) => existsSync(path.join("bench", "data", f)));
  check("bench tasks: valid, data files exist, every expected value passes its own check", problems.length === 0, problems.join("; "));
  check("bench tasks: 50 to 100 tasks, several families, some not worth a tool",
    tasks.length >= 50 && tasks.length <= 100 && new Set(tasks.map((t) => t.family)).size >= 8 && tasks.filter((t) => !t.build_worthy).length >= 5
    && ["easy", "medium", "hard"].every((d) => tasks.some((t) => t.difficulty === d)), `${tasks.length} tasks`);
  const dup = validateTasks([tasks[0], tasks[0], { ...tasks[1], id: "x1", expected: "seven", check: { type: "number" } }], () => false);
  check("bench tasks: the validator catches duplicates, missing files and wrong expected values",
    dup.some((p) => p.startsWith("duplicate")) && dup.some((p) => p.includes("missing data file")) && dup.some((p) => p.includes("fails its own check")), dup.join("; "));

  // ---------- invoking Claude: isolation by construction ----------
  const cfg = { model: "sonnet", effort: "medium", maxTurns: 80, maxBudgetUsd: 4 };
  const args = buildClaudeArgs("hi", cfg, { mcpConfig: "m.json", settings: "s.json" });
  const after = (f: string) => args[args.indexOf(f) + 1];
  check("bench invoke: project settings only, strict MCP config, limits and stream-json",
    after("--setting-sources") === "project" && args.includes("--strict-mcp-config") && after("--mcp-config") === "m.json" && after("--settings") === "s.json"
    && after("--max-turns") === "80" && after("--max-budget-usd") === "4" && after("--output-format") === "stream-json" && args.includes("--no-session-persistence")
    && after("--model") === "sonnet" && !args.includes("--dangerously-skip-permissions"), args.join(" "));
  const iso = isolationSettings(["x"], "H", JSON.parse(readFileSync(path.join("playground", ".claude", "settings.json"), "utf8")).permissions);
  check("bench invoke: the user's global CLAUDE.md is excluded, the playground's permissions carried over",
    iso.claudeMdExcludes.join() === [path.join("H", ".claude", "CLAUDE.md"), "x"].join() && iso.permissions.allow.includes("mcp__forge")
    && ["Bash", "Write", "Edit"].every((t) => iso.permissions.deny.includes(t)));
  const env = cleanEnv({ PATH: "p", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "claude-desktop", MCP_X: "1", FORGE_REGISTRY: "registry", CLAUDE_CODE_OAUTH_TOKEN: "t", HOME: "h" });
  check("bench invoke: parent Claude session env and FORGE_REGISTRY are dropped, credentials kept",
    env.PATH === "p" && env.HOME === "h" && env.CLAUDE_CODE_OAUTH_TOKEN === "t" && !("CLAUDECODE" in env) && !("CLAUDE_CODE_ENTRYPOINT" in env)
    && !("MCP_X" in env) && !("FORGE_REGISTRY" in env) && env.CLAUDE_CODE_DISABLE_AUTO_MEMORY === "1");
  const mc = mcpConfig("/x/dist/server.js", "/runs/a/registry");
  check("bench invoke: the MCP config passes FORGE_REGISTRY to the forge server", Object.keys(mc.mcpServers).join() === "forge"
    && mc.mcpServers.forge.env.FORGE_REGISTRY === "/runs/a/registry" && mc.mcpServers.forge.args[0] === "/x/dist/server.js");
  const real = path.resolve("registry");
  const refused = (p: string) => { try { assertSafeRegistry(p, real); return false; } catch { return true; } };
  check("bench invoke: the real registry is refused, run registries allowed",
    refused(real) && refused(path.join(real, "sub")) && !refused(path.resolve("bench", "runs", "x", "registry")) && !refused(path.join(os.tmpdir(), "registry")));
  const ws = path.join(os.tmpdir(), "ws");
  const goodInit = { type: "system", subtype: "init", cwd: ws, tools: ["Read", "Task", "mcp__forge__forge_list"], mcp_servers: [{ name: "forge", status: "connected" }], agents: ["tool-builder", "tool-tester", "tool-reviewer", "tool-librarian", "Explore"] };
  check("bench invoke: init check accepts an isolated session", checkInit(goodInit, ws).length === 0, checkInit(goodInit, ws).join("; "));
  const leaky = checkInit({ ...goodInit, tools: [...goodInit.tools, "Bash", "mcp__other__x"], mcp_servers: [{ name: "forge", status: "connected" }, { name: "other", status: "connected" }], agents: ["Explore"], cwd: "/elsewhere" }, ws);
  check("bench invoke: init check flags extra tools, extra MCP servers, missing subagents and a wrong cwd",
    leaky.length === 4 && checkInit(undefined, ws).length === 1 && checkInit({ ...goodInit, mcp_servers: [{ name: "forge", status: "failed" }] }, ws).length === 1, leaky.join("; "));
  const prompt = taskPrompt({ id: "t07", prompt: "Count words.", answer_format: "a JSON number" });
  check("bench invoke: the prompt gives the task_id and asks for a final ANSWER line", prompt.includes('Use "t07" as task_id') && prompt.includes("Count words.")
    && /ANSWER: <JSON value>/.test(prompt) && prompt.includes("a JSON number"));

  // ---------- per-task summary from log events ----------
  const ev = (event: string, extra: Record<string, unknown> = {}): LogEvent => ({ ts: "2026-01-01T00:00:00.000Z", event, ...extra });
  const sum1 = summarizeTask([
    ev("gap_reported", { decision: "build", missing_capability: "csv", task_id: "t1" }), ev("gap_reported", { decision: "compose", missing_capability: "x" }),
    ev("reviewed", { tool: "csv", approved: false }), ev("publish_failed", { tool: "csv" }), ev("published", { tool: "csv", version: 1, new_tool: true }),
    ev("published", { tool: "sum", version: 2, new_tool: false }), ev("call", { tool: "csv", ok: true }), ev("call", { tool: "sum", ok: false }), ev("call", { tool: "sum", ok: true }),
  ], ["sum"], "t1");
  check("bench summary: gaps, fix rounds, new tools vs versions, reuse",
    sum1.gaps.length === 2 && sum1.gaps[0].has_task_id && !sum1.gaps[1].has_task_id && sum1.fix_rounds === 2 && sum1.new_tools.join() === "csv"
    && sum1.new_versions.join() === "sum" && sum1.calls === 3 && sum1.calls_ok === 2 && sum1.reused_tools.join() === "sum" && sum1.tools_called.join() === "csv,sum", JSON.stringify(sum1));
  check("bench summary: how a task was solved", solvedBy(true, sum1) === "built" && solvedBy(true, { new_tools: [], new_versions: [], calls: 2, reused_tools: ["a"] }) === "reuse"
    && solvedBy(true, { new_tools: [], new_versions: [], calls: 0, reused_tools: [] }) === "no_tool" && solvedBy(false, sum1) === null);

  // ---------- report logic on synthetic results ----------
  const mk = (i: number, mode: "learning" | "baseline", pass: boolean, extra: Partial<TaskResult> = {}): TaskResult => ({
    id: `t${String(i).padStart(2, "0")}`, index: i, run: mode, mode, family: i % 2 ? "sales" : "text", build_worthy: i % 5 !== 0, pass, reason: pass ? "correct" : "expected 1, got 2",
    answer_raw: "1", status: "success", duration_ms: 60_000, cost_usd: 0.5, num_turns: 10,
    usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 850 },
    tools_before: [], tools_after: [], gaps: [{ decision: "build", missing_capability: "x", has_task_id: true }], new_tools: [], new_versions: [],
    publish_failed: 0, reviews_rejected: 0, fix_rounds: 0, drafts_rejected: 0, deprecated: [], calls: 1, calls_ok: 1, tools_called: ["a"], reused_tools: [],
    solved_by: pass ? "built" : null, started_at: "2026-01-01T00:00:00.000Z", ...extra,
  });
  // Learning: 25 tasks, tools grow by one per task up to 12; first 10 pass 6, then 9 of 10, then 5 of 5. Baseline: 5 of 10 per window.
  const learning = Array.from({ length: 25 }, (_, k) => {
    const i = k + 1, pass = i <= 10 ? i <= 6 : i <= 20 ? i !== 15 : true, tools = Math.min(12, i);
    return mk(i, "learning", pass, { tools_before: Array.from({ length: Math.min(12, i - 1) }, (_, j) => `tool${j}`), tools_after: Array.from({ length: tools }, (_, j) => `tool${j}`),
      solved_by: pass ? (i > 12 ? "reuse" : "built") : null, new_tools: i <= 12 ? [`tool${i - 1}`] : [], gaps: i > 12 ? [{ decision: "compose", missing_capability: "x", has_task_id: true }] : [{ decision: "build", missing_capability: "x", has_task_id: true }] });
  });
  const baseline = Array.from({ length: 25 }, (_, k) => mk(k + 1, "baseline", (k + 1) % 2 === 0, { cost_usd: 1, status: k === 3 ? "timeout" : "success" }));
  const cps = checkpoints(learning);
  check("bench report: checkpoints every 10 tasks with a final partial window",
    cps.map((c) => c.upTo).join() === "10,20,25" && cps.map((c) => `${c.windowPassed}/${c.windowDone}`).join() === "6/10,9/10,5/5"
    && cps.map((c) => c.passed).join() === "6,15,20" && cps.map((c) => c.activeTools).join() === "10,12,12" && cps[1].cost === 10, JSON.stringify(cps));
  check("bench report: baseline checkpoints carry no tool count", checkpoints(baseline).every((c) => c.activeTools === null));
  const tl = totals(learning), tb = totals(baseline);
  check("bench report: totals (pass rate, cost, gaps, reuse, not-worth-it tasks)",
    tl.passed === 20 && tl.tasks === 25 && tl.cost === 12.5 && tl.gaps.build === 12 && tl.gaps.compose === 13 && tl.solvedBy.reuse === 12 && tl.solvedBy.built === 8
    && tl.finalTools === 12 && tl.newTools === 12 && tl.notWorthIt.tasks === 5 && tl.notWorthIt.built === 2 && tb.timeouts === 1 && tb.tokens === 25 * 1000, JSON.stringify(tl));
  const hl = headline(learning, baseline) ?? "";
  check("bench report: headline states start, end, first and last window, and the baseline",
    hl.includes("Started with 0 tools; after 25 tasks the learning run had 12 active tools") && hl.includes("from 60% on tasks 1–10 to 100% on tasks 21–25")
    && hl.includes("80% overall, against 48% for the baseline") && headline([], null) === null, hl);
  const md = buildReport([{ name: "learning", mode: "learning", config: { model: "sonnet", effort: "medium", maxTurns: 80, timeoutMin: 25, maxBudgetUsd: 4 }, results: learning },
    { name: "baseline", mode: "baseline", config: { model: "sonnet" }, results: baseline }], { generatedAt: "now" });
  check("bench report: Markdown has every section, the failures and the caveats",
    ["## Runs", "## Success rate and tool count every 10 tasks", "## Totals", "## Gap decisions", "## How passed tasks were solved", "## Success by task family", "## Failures", "## What weakens this comparison"]
      .every((h) => md.includes(h)) && md.includes("| 20 | 90% (9/10) | 75% | 12 | 50% (5/10) | 50% |") && md.includes("| learning | t15 | success | expected 1, got 2 |")
    && md.includes("One run per mode") && md.includes("Builder and tester share assumptions"), md.slice(0, 400));
  const partialMd = buildReport([{ name: "learning", mode: "learning", config: {}, results: learning.slice(0, 5) }, { name: "baseline", mode: "baseline", config: {}, results: baseline.slice(0, 3) }]);
  check("bench report: runs over different tasks are flagged", partialMd.includes("The two runs cover different tasks"));

  // ---------- metrics: per-task series and baseline resets ----------
  const bm = computeMetrics([
    ev("bench_task_started", { task_id: "t01" }), ev("published", { tool: "a", version: 1, new_tool: true }), ev("bench_task_finished", { task_id: "t01", index: 1, pass: true, cost_usd: 0.4 }),
    ev("bench_reset", { task_id: "t02" }), ev("bench_task_started", { task_id: "t02" }), ev("published", { tool: "a", version: 1, new_tool: true }), ev("published", { tool: "b", version: 1, new_tool: true }),
    ev("bench_task_finished", { task_id: "t02", index: 2, pass: false }), ev("bench_reset", { task_id: "t03" }), ev("bench_task_finished", { task_id: "t03", index: 3, pass: true }),
  ]);
  check("metrics: benchmark tasks give a per-task series with running success rate",
    bm.tasks.map((t) => `${t.task_id}:${t.pass ? 1 : 0}:${t.active}:${t.passed}/${t.done}`).join() === "t01:1:1:1/1,t02:0:2:1/2,t03:1:0:2/3"
    && Math.abs(bm.tasks[2].rate - 2 / 3) < 1e-9 && bm.tasks[0].cost_usd === 0.4 && bm.tasks[1].cost_usd === null, JSON.stringify(bm.tasks));
  check("metrics: bench_reset sets the active tool count to 0", bm.toolCount.map((p) => `${p.change}:${p.active}`).join() === "born:1,reset:0,born:1,born:2,reset:0" && bm.tools.active === 0);
  check("metrics: logs without benchmark events have no task series", computeMetrics([ev("published", { tool: "a", version: 1 })]).tasks.length === 0);
}

// The agent prompts must agree on one error convention (a contradiction here caused failed publishes in the Haiku pilot).
export function promptChecks(check: Check) {
  const read = (f: string) => readFileSync(path.join("playground", f), "utf8");
  const tester = read(".claude/agents/tool-tester.md"), builder = read(".claude/agents/tool-builder.md"), main = read("CLAUDE.md");
  check("prompts: the main agent's spec states the error convention, and the builder and tester follow the spec",
    /error convention/.test(main) && /the way the spec says/.test(builder) && /error convention in the spec/.test(tester)
    && /Never use `expectError` for a tool that returns/.test(tester));
}
