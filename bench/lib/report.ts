// Benchmark bookkeeping and the Markdown report. Pure: no I/O. The runner turns each task's new log events into a
// TaskResult with summarizeTask; bench/report.ts reads results files and calls buildReport.
import { DECISIONS, type Decision, type LogEvent } from "../../src/metrics.js";

export type Mode = "learning" | "baseline";

export type TaskResult = {
  id: string;
  /** 1-based position in the task file. */
  index: number;
  run: string;
  mode: Mode;
  family: string;
  build_worthy: boolean;
  pass: boolean;
  reason: string;
  answer_raw: string | null;
  /** How the session ended: "success", "timeout", "error_max_turns", "error_max_budget_usd", "error_during_execution", "no_result". */
  status: string;
  duration_ms: number;
  cost_usd: number;
  num_turns: number;
  usage: { input_tokens: number; output_tokens: number; cache_creation_input_tokens: number; cache_read_input_tokens: number };
  tools_before: string[];
  tools_after: string[];
  gaps: { decision: string; missing_capability: string; has_task_id: boolean }[];
  new_tools: string[];
  new_versions: string[];
  publish_failed: number;
  reviews_rejected: number;
  fix_rounds: number;
  drafts_rejected: number;
  deprecated: string[];
  calls: number;
  calls_ok: number;
  tools_called: string[];
  /** Tools called in this task that were already active before it started. */
  reused_tools: string[];
  /** For passed tasks: "built" (published a new tool or version), "reuse" (only existing tools), "no_tool" (no forge tool called). */
  solved_by: "built" | "reuse" | "no_tool" | null;
  started_at: string;
};

export type TaskSummary = Pick<TaskResult, "gaps" | "new_tools" | "new_versions" | "publish_failed" | "reviews_rejected" | "fix_rounds" | "drafts_rejected" | "deprecated" | "calls" | "calls_ok" | "tools_called" | "reused_tools">;

/** What happened during one task, from the log events it added. `toolsBefore` are the tools active when it started. */
export function summarizeTask(events: LogEvent[], toolsBefore: string[], taskId: string): TaskSummary {
  const before = new Set(toolsBefore);
  const s: TaskSummary = { gaps: [], new_tools: [], new_versions: [], publish_failed: 0, reviews_rejected: 0, fix_rounds: 0, drafts_rejected: 0, deprecated: [], calls: 0, calls_ok: 0, tools_called: [], reused_tools: [] };
  const called = new Set<string>();
  for (const e of events) {
    const tool = typeof e.tool === "string" ? e.tool : undefined;
    switch (e.event) {
      case "gap_reported":
        s.gaps.push({ decision: String(e.decision), missing_capability: String(e.missing_capability ?? ""), has_task_id: e.task_id === taskId });
        break;
      case "published":
        if (tool) (e.new_tool === false || before.has(tool) ? s.new_versions : s.new_tools).push(tool);
        break;
      case "publish_failed": s.publish_failed++; break;
      case "reviewed": if (e.approved === false) s.reviews_rejected++; break;
      case "rejected": s.drafts_rejected++; break;
      case "deprecated": if (tool) s.deprecated.push(tool); break;
      case "call":
        s.calls++;
        if (e.ok === true) s.calls_ok++;
        if (tool) called.add(tool);
        break;
    }
  }
  s.fix_rounds = s.publish_failed + s.reviews_rejected;
  s.tools_called = [...called].sort();
  s.reused_tools = s.tools_called.filter((t) => before.has(t));
  return s;
}

export function solvedBy(pass: boolean, s: Pick<TaskSummary, "new_tools" | "new_versions" | "calls" | "reused_tools">): TaskResult["solved_by"] {
  if (!pass) return null;
  if (s.new_tools.length || s.new_versions.length) return "built";
  if (s.calls > 0) return "reuse";
  return "no_tool";
}

// ---------- report ----------

export type RunData = { name: string; mode: Mode; config: Record<string, unknown>; results: TaskResult[] };

const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "–");
const usd = (x: number) => `$${x.toFixed(2)}`;
const mins = (ms: number) => (ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)} h` : `${(ms / 60_000).toFixed(1)} min`);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const tokens = (r: TaskResult) => r.usage.input_tokens + r.usage.output_tokens + r.usage.cache_creation_input_tokens + r.usage.cache_read_input_tokens;
const fmtTokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

export type Checkpoint = { upTo: number; done: number; passed: number; windowDone: number; windowPassed: number; activeTools: number | null; cost: number; durationMs: number };

/** Success rate and tool count after every `every` tasks (by task position), plus a final partial checkpoint. */
export function checkpoints(results: TaskResult[], every = 10): Checkpoint[] {
  const rs = [...results].sort((a, b) => a.index - b.index);
  if (!rs.length) return [];
  const last = rs.at(-1)!.index;
  const out: Checkpoint[] = [];
  for (let upTo = every; upTo < last + every; upTo += every) {
    const end = Math.min(upTo, last);
    const done = rs.filter((r) => r.index <= end);
    const win = done.filter((r) => r.index > upTo - every);
    if (!win.length) continue;
    const lastDone = done.at(-1)!;
    out.push({
      upTo: end, done: done.length, passed: done.filter((r) => r.pass).length,
      windowDone: win.length, windowPassed: win.filter((r) => r.pass).length,
      activeTools: lastDone.mode === "learning" ? lastDone.tools_after.length : null,
      cost: sum(done.map((r) => r.cost_usd)), durationMs: sum(done.map((r) => r.duration_ms)),
    });
  }
  return out;
}

export type Totals = {
  tasks: number; passed: number; cost: number; durationMs: number; tokens: number;
  timeouts: number; turnLimit: number; budgetLimit: number; noAnswer: number;
  newTools: number; newVersions: number; fixRounds: number; publishFailed: number; reviewsRejected: number;
  gaps: Record<Decision | "other", number>; tasksWithoutGap: number; gapsWithoutTaskId: number;
  solvedBy: { built: number; reuse: number; no_tool: number };
  /** Tasks the author marked not worth a tool, and how many of them still got a new tool or version. */
  notWorthIt: { tasks: number; built: number; passed: number };
  finalTools: number;
};

export function totals(results: TaskResult[]): Totals {
  const gaps = Object.fromEntries([...DECISIONS, "other"].map((d) => [d, 0])) as Totals["gaps"];
  for (const r of results) for (const g of r.gaps) gaps[(DECISIONS as readonly string[]).includes(g.decision) ? (g.decision as Decision) : "other"]++;
  const nw = results.filter((r) => !r.build_worthy);
  const sorted = [...results].sort((a, b) => a.index - b.index);
  return {
    tasks: results.length, passed: results.filter((r) => r.pass).length,
    cost: sum(results.map((r) => r.cost_usd)), durationMs: sum(results.map((r) => r.duration_ms)), tokens: sum(results.map(tokens)),
    timeouts: results.filter((r) => r.status === "timeout").length,
    turnLimit: results.filter((r) => r.status === "error_max_turns").length,
    budgetLimit: results.filter((r) => r.status === "error_max_budget_usd").length,
    noAnswer: results.filter((r) => r.reason === "no ANSWER line").length,
    newTools: sum(results.map((r) => r.new_tools.length)), newVersions: sum(results.map((r) => r.new_versions.length)),
    fixRounds: sum(results.map((r) => r.fix_rounds)), publishFailed: sum(results.map((r) => r.publish_failed)), reviewsRejected: sum(results.map((r) => r.reviews_rejected)),
    gaps, tasksWithoutGap: results.filter((r) => !r.gaps.length).length, gapsWithoutTaskId: sum(results.map((r) => r.gaps.filter((g) => !g.has_task_id).length)),
    solvedBy: { built: results.filter((r) => r.solved_by === "built").length, reuse: results.filter((r) => r.solved_by === "reuse").length, no_tool: results.filter((r) => r.solved_by === "no_tool").length },
    notWorthIt: { tasks: nw.length, built: nw.filter((r) => r.new_tools.length + r.new_versions.length > 0).length, passed: nw.filter((r) => r.pass).length },
    finalTools: sorted.at(-1)?.tools_after.length ?? 0,
  };
}

/** The one-sentence result, or null without a learning run. */
export function headline(learning: TaskResult[], baseline: TaskResult[] | null, every = 10): string | null {
  if (!learning.length) return null;
  const t = totals(learning);
  const cps = checkpoints(learning, every);
  const first = cps[0], last = cps.at(-1)!;
  let s = `Started with 0 tools; after ${t.tasks} tasks the learning run had ${t.finalTools} active tools.`;
  if (cps.length > 1) s += ` Success rate went from ${pct(first.windowPassed, first.windowDone)} on tasks 1–${first.upTo} to ${pct(last.windowPassed, last.windowDone)} on tasks ${last.upTo - last.windowDone + 1}–${last.upTo}`;
  else s += ` Success rate ${pct(t.passed, t.tasks)}`;
  if (baseline?.length) {
    const ids = new Set(learning.map((r) => r.id));
    const b = baseline.filter((r) => ids.has(r.id));
    const bt = totals(b);
    s += ` (${pct(t.passed, t.tasks)} overall, against ${pct(bt.passed, bt.tasks)} for the baseline that starts every task with 0 tools; cost ${usd(t.cost)} vs ${usd(bt.cost)}).`;
  } else s += ` (${pct(t.passed, t.tasks)} overall; no baseline run yet).`;
  return s;
}

export function buildReport(runs: RunData[], opts: { title?: string; every?: number; generatedAt?: string } = {}): string {
  const every = opts.every ?? 10;
  const L = runs.find((r) => r.mode === "learning");
  const B = runs.find((r) => r.mode === "baseline");
  const out: string[] = [];
  const line = (s = "") => out.push(s);
  line(`# ${opts.title ?? "tool-forge benchmark report"}`);
  line();
  if (opts.generatedAt) line(`Generated ${opts.generatedAt} from \`bench/runs/*/results.jsonl\`. Graded by \`bench/lib/grade.ts\` against expected answers; the agent's own report is not used.`);
  line();
  const h = L ? headline(L.results, B?.results ?? null, every) : null;
  if (h) { line(`**Headline.** ${h}`); line(); }
  if (L && B) {
    const li = new Set(L.results.map((r) => r.id)), bi = new Set(B.results.map((r) => r.id));
    const onlyL = [...li].filter((i) => !bi.has(i)), onlyB = [...bi].filter((i) => !li.has(i));
    if (onlyL.length || onlyB.length) { line(`> The two runs cover different tasks (only in learning: ${onlyL.length}, only in baseline: ${onlyB.length}). Totals are per run; compare the checkpoint rows that both runs reached.`); line(); }
  }

  line("## Runs");
  line();
  line("| Run | Mode | Model | Effort | Tasks | Max turns | Timeout | Budget/task |");
  line("|---|---|---|---|---|---|---|---|");
  for (const r of runs) {
    const c = r.config;
    line(`| ${r.name} | ${r.mode} | ${c.model ?? "?"} | ${c.effort ?? "?"} | ${r.results.length} | ${c.maxTurns ?? "?"} | ${c.timeoutMin ?? "?"} min | ${c.maxBudgetUsd !== undefined ? usd(Number(c.maxBudgetUsd)) : "?"} |`);
  }
  line();

  line(`## Success rate and tool count every ${every} tasks`);
  line();
  const cpL = L ? checkpoints(L.results, every) : [], cpB = B ? checkpoints(B.results, every) : [];
  const rows = new Map<number, { l?: Checkpoint; b?: Checkpoint }>();
  for (const c of cpL) rows.set(c.upTo, { ...rows.get(c.upTo), l: c });
  for (const c of cpB) rows.set(c.upTo, { ...rows.get(c.upTo), b: c });
  line("| After task | Learning: last window | Learning: overall | Learning: active tools | Baseline: last window | Baseline: overall | Learning cost | Baseline cost |");
  line("|---|---|---|---|---|---|---|---|");
  for (const [upTo, { l, b }] of [...rows].sort((a, b) => a[0] - b[0])) {
    line(`| ${upTo} | ${l ? `${pct(l.windowPassed, l.windowDone)} (${l.windowPassed}/${l.windowDone})` : "–"} | ${l ? pct(l.passed, l.done) : "–"} | ${l?.activeTools ?? "–"} | ${b ? `${pct(b.windowPassed, b.windowDone)} (${b.windowPassed}/${b.windowDone})` : "–"} | ${b ? pct(b.passed, b.done) : "–"} | ${l ? usd(l.cost) : "–"} | ${b ? usd(b.cost) : "–"} |`);
  }
  line();
  line("\"Last window\" is the success rate of those (up to) " + every + " tasks alone; \"overall\" is cumulative. The baseline resets the registry before every task, so it has no tool count to carry.");
  line();

  const T = runs.map((r) => ({ r, t: totals(r.results) }));
  line("## Totals");
  line();
  line(`| | ${T.map(({ r }) => r.name).join(" | ")} |`);
  line(`|---|${T.map(() => "---").join("|")}|`);
  const row = (label: string, f: (t: Totals) => string) => line(`| ${label} | ${T.map(({ t }) => f(t)).join(" | ")} |`);
  row("Tasks passed", (t) => `${t.passed}/${t.tasks} (${pct(t.passed, t.tasks)})`);
  row("Total cost (API-equivalent)", (t) => usd(t.cost));
  row("Cost per task", (t) => (t.tasks ? usd(t.cost / t.tasks) : "–"));
  row("Total time", (t) => mins(t.durationMs));
  row("Time per task", (t) => (t.tasks ? mins(t.durationMs / t.tasks) : "–"));
  row("Tokens (incl. cache)", (t) => fmtTokens(t.tokens));
  row("Timeouts / turn limit / budget limit", (t) => `${t.timeouts} / ${t.turnLimit} / ${t.budgetLimit}`);
  row("No ANSWER line", (t) => String(t.noAnswer));
  row("New tools published", (t) => String(t.newTools));
  row("New versions published", (t) => String(t.newVersions));
  row("Fix rounds (failed publishes + rejected reviews)", (t) => `${t.fixRounds} (${t.publishFailed} + ${t.reviewsRejected})`);
  row("Active tools at the end", (t) => String(t.finalTools));
  line();

  line("## Gap decisions (knowing when not to build)");
  line();
  line(`| | ${T.map(({ r }) => r.name).join(" | ")} |`);
  line(`|---|${T.map(() => "---").join("|")}|`);
  for (const d of [...DECISIONS, "other"] as const) row(d, (t) => String(t.gaps[d]));
  row("Tasks with no gap reported", (t) => `${t.tasksWithoutGap}/${t.tasks}`);
  row("Gaps without this task's task_id", (t) => String(t.gapsWithoutTaskId));
  row("\"Not worth a tool\" tasks that built one anyway", (t) => `${t.notWorthIt.built}/${t.notWorthIt.tasks}`);
  line();
  line("\"Not worth a tool\" is the task author's label (`build_worthy: false` in `bench/tasks.jsonl`: one-off lookups and trivial questions), not something the grader checks.");
  line();

  line("## How passed tasks were solved");
  line();
  line(`| | ${T.map(({ r }) => r.name).join(" | ")} |`);
  line(`|---|${T.map(() => "---").join("|")}|`);
  row("Built a tool or version", (t) => `${t.solvedBy.built} (${pct(t.solvedBy.built, t.passed)})`);
  row("Reused existing tools only", (t) => `${t.solvedBy.reuse} (${pct(t.solvedBy.reuse, t.passed)})`);
  row("No forge tool called", (t) => `${t.solvedBy.no_tool} (${pct(t.solvedBy.no_tool, t.passed)})`);
  line();
  line("\"Reused\" means the task published nothing and called at least one tool that was active before it started (in the baseline that can only happen within the same task, so it stays near zero by design).");
  line();

  const families = [...new Set(runs.flatMap((r) => r.results.map((x) => x.family)))].sort();
  if (families.length) {
    line("## Success by task family");
    line();
    line(`| Family | ${runs.map((r) => r.name).join(" | ")} |`);
    line(`|---|${runs.map(() => "---").join("|")}|`);
    for (const f of families) line(`| ${f} | ${runs.map((r) => { const xs = r.results.filter((x) => x.family === f); return xs.length ? `${xs.filter((x) => x.pass).length}/${xs.length}` : "–"; }).join(" | ")} |`);
    line();
  }

  const fails = runs.flatMap((r) => r.results.filter((x) => !x.pass).map((x) => ({ run: r.name, x })));
  line("## Failures");
  line();
  if (!fails.length) line("None.");
  else {
    line("| Run | Task | Status | Reason |");
    line("|---|---|---|---|");
    for (const { run, x } of fails.sort((a, b) => a.x.index - b.x.index || a.run.localeCompare(b.run))) line(`| ${run} | ${x.id} | ${x.status} | ${x.reason.replace(/\|/g, "\\|")} |`);
  }
  line();

  line("## What weakens this comparison");
  line();
  line("- **One run per mode.** Agent runs are noisy; a few tasks flipping would move the rates by several points. No confidence intervals.");
  line("- **One task order.** Tools built early help later tasks of the same family; a different order would give different curves. The task set was written to overlap on purpose, so it favours reuse.");
  line("- **The task author also wrote the expected answers** (computed by `bench/make-tasks.ts`). Where a prompt is ambiguous, both modes suffer equally, but it is still one person's reading.");
  line("- **Builder and tester share assumptions.** They are the same model reading the same spec, so a misunderstanding of the spec passes its own tests. The grader catches it only when it changes the final answer.");
  line("- **Cost is the API-equivalent price** reported by `claude -p`; on a subscription it is not what was billed, but usage limits still apply.");
  line("- **Baseline is not \"no tools\".** It still builds tools inside each task; it just can't keep them. It measures the value of persistence, not of tool building itself.");
  return out.join("\n") + "\n";
}
