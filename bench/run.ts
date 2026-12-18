// Benchmark runner: feeds bench/tasks.jsonl to Claude Code headless, one fresh session per task, and grades each answer.
//
//   npm run bench -- --mode learning [--run NAME] [--limit N] [--model sonnet] [--effort medium] ...
//   npm run bench -- --mode baseline --run baseline-pilot --limit 8
//   npm run bench -- --check-isolation      (one cheap session that shows what the agent can see)
//
// learning: one registry kept across all tasks. baseline: the registry is wiped before every task.
// Each run lives in bench/runs/<run>/ (git-ignored): run.json, results.jsonl (one line per finished task),
// transcripts/<id>.jsonl, and registry/ (point FORGE_REGISTRY at it for npm run dashboard / stats).
// Resumable: rerun the same command and finished tasks are skipped. The real registry/ is never used.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseLog, type LogEvent } from "../src/metrics.js";
import { grade, validateTasks, type Task } from "./lib/grade.js";
import { ancestorDirs, assertSafeRegistry, buildClaudeArgs, checkInit, cleanEnv, isolationSettings, mcpConfig, taskPrompt, type InitMessage, type RunConfig } from "./lib/invoke.js";
import { solvedBy, summarizeTask, type Mode, type TaskResult } from "./lib/report.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL_REGISTRY = path.join(ROOT, "registry");
const SERVER_JS = path.join(ROOT, "dist", "server.js");

// ---------- arguments ----------
const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const opt = (name: string, def?: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def; };
if (flag("help") || flag("h")) {
  console.log(`Usage: npm run bench -- --mode learning|baseline [options]
  --run NAME             run folder under bench/runs/ (default: the mode)
  --tasks FILE           task file (default bench/tasks.jsonl)
  --limit N              only the first N tasks of the file
  --model M              model alias or id (default sonnet)
  --effort E             low|medium|high|xhigh|max (default medium)
  --max-turns N          per task (default 80)
  --timeout-min N        per task wall clock, then the session is killed (default 25)
  --max-budget-usd X     per task, enforced by claude -p (default 4)
  --workdir DIR          where the playground copy lives (default: OS temp dir, outside the repo)
  --claude-bin PATH      Claude Code executable (default: claude)
  --check-isolation      run one cheap session (haiku) and print what the agent can see, then exit`);
  process.exit(0);
}
const checkOnly = flag("check-isolation");
const mode = (opt("mode") ?? (checkOnly ? "learning" : "")) as Mode;
if (mode !== "learning" && mode !== "baseline") { console.error("Pass --mode learning or --mode baseline (see --help)."); process.exit(1); }
const runName = opt("run", checkOnly ? "isolation-check" : mode)!;
if (!/^[\w.-]{1,60}$/.test(runName)) { console.error(`Bad run name: ${runName}`); process.exit(1); }
const cfg: RunConfig & { timeoutMin: number } = {
  model: opt("model", checkOnly ? "haiku" : "sonnet")!,
  effort: opt("effort", checkOnly ? "low" : "medium")!,
  maxTurns: Number(opt("max-turns", checkOnly ? "4" : "80")),
  maxBudgetUsd: Number(opt("max-budget-usd", checkOnly ? "0.5" : "4")),
  timeoutMin: Number(opt("timeout-min", checkOnly ? "3" : "25")),
};
for (const [k, v] of Object.entries(cfg)) if (typeof v === "number" && !(v > 0)) { console.error(`Bad --${k}: ${v}`); process.exit(1); }
const claudeBin = opt("claude-bin", "claude")!;
const tasksFile = path.resolve(opt("tasks", path.join(ROOT, "bench", "tasks.jsonl"))!);
const limit = opt("limit") ? Number(opt("limit")) : Infinity;

// ---------- tasks ----------
const tasksText = readFileSync(tasksFile, "utf8");
const allTasks: Task[] = tasksText.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
const dataDir = path.join(path.dirname(tasksFile), "data");
const problems = validateTasks(allTasks, (f) => existsSync(path.join(dataDir, f)));
if (problems.length) { console.error("Task file problems:\n  " + problems.join("\n  ")); process.exit(1); }
const tasks = allTasks.slice(0, limit);
const tasksHash = createHash("sha256").update(tasksText).digest("hex").slice(0, 16);

// ---------- preflight ----------
const die = (msg: string): never => { console.error(msg); process.exit(1); };
if (!existsSync(SERVER_JS)) die("dist/server.js is missing: run npm run build first.");
if (spawnSync("docker", ["image", "inspect", "tool-forge-sandbox"], { stdio: "ignore" }).status !== 0) {
  die("Docker isn't running, or the tool-forge-sandbox image is missing. Start Docker Desktop, then npm run sandbox:build.");
}

// ---------- run folder ----------
const runDir = path.join(ROOT, "bench", "runs", runName);
const logDir = path.join(runDir, "registry"); // the log the dashboard reads (FORGE_REGISTRY=bench/runs/<run>/registry)
const serverRegistry = mode === "learning" ? logDir : path.join(runDir, "scratch-registry");
assertSafeRegistry(logDir, REAL_REGISTRY);
assertSafeRegistry(serverRegistry, REAL_REGISTRY);
const transcripts = path.join(runDir, "transcripts");
mkdirSync(transcripts, { recursive: true });
mkdirSync(logDir, { recursive: true });
const runJson = path.join(runDir, "run.json");
const identity = { mode, model: cfg.model, effort: cfg.effort, tasksHash };
if (existsSync(runJson)) {
  const prev = JSON.parse(readFileSync(runJson, "utf8"));
  for (const k of Object.keys(identity) as (keyof typeof identity)[]) {
    if (prev[k] !== identity[k]) die(`bench/runs/${runName} was started with ${k}=${prev[k]}, not ${identity[k]}. Use another --run name.`);
  }
} else writeFileSync(runJson, JSON.stringify({ ...identity, ...cfg, run: runName, startedAt: new Date().toISOString(), claudeVersion: spawnSync(claudeBin, ["--version"], { encoding: "utf8" }).stdout?.trim() }, null, 2));

// ---------- workspace: a copy of the playground outside the repo ----------
const workspace = path.resolve(opt("workdir", path.join(os.tmpdir(), "tool-forge-bench", runName))!);
for (const d of ancestorDirs(workspace).slice(1)) {
  for (const f of ["CLAUDE.md", "CLAUDE.local.md"]) if (existsSync(path.join(d, f))) die(`${path.join(d, f)} would leak into the agent's context. Pick a --workdir outside any folder with a CLAUDE.md.`);
}
rmSync(workspace, { recursive: true, force: true });
mkdirSync(path.join(workspace, ".claude"), { recursive: true });
cpSync(path.join(ROOT, "playground", "CLAUDE.md"), path.join(workspace, "CLAUDE.md"));
cpSync(path.join(ROOT, "playground", ".claude", "settings.json"), path.join(workspace, ".claude", "settings.json"));
cpSync(path.join(ROOT, "playground", ".claude", "agents"), path.join(workspace, ".claude", "agents"), { recursive: true });
cpSync(dataDir, path.join(workspace, "data"), { recursive: true });
const mcpFile = path.join(runDir, "mcp.json");
writeFileSync(mcpFile, JSON.stringify(mcpConfig(SERVER_JS, serverRegistry), null, 2));
const settingsFile = path.join(runDir, "settings.json");
const playgroundSettings = JSON.parse(readFileSync(path.join(ROOT, "playground", ".claude", "settings.json"), "utf8"));
writeFileSync(settingsFile, JSON.stringify(isolationSettings([path.join(ROOT, "CLAUDE.md")], os.homedir(), playgroundSettings.permissions), null, 2));

// ---------- helpers ----------
const logFile = path.join(serverRegistry, "log.jsonl");
const readEvents = (file: string): LogEvent[] => (existsSync(file) ? parseLog(readFileSync(file, "utf8")).events : []);
const mark = (event: string, data: Record<string, unknown>) =>
  appendFileSync(path.join(logDir, "log.jsonl"), JSON.stringify({ ts: new Date().toISOString(), event, ...data }) + "\n", "utf8");
/** Active tools: published and not deprecated, read straight from meta.json files. */
function activeTools(registry: string): string[] {
  if (!existsSync(registry)) return [];
  const out: string[] = [];
  for (const e of readdirSync(registry, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    try {
      const m = JSON.parse(readFileSync(path.join(registry, e.name, "meta.json"), "utf8"));
      if (m.published !== null && m.published !== undefined && !m.deprecated) out.push(m.name);
    } catch { /* not a tool folder */ }
  }
  return out.sort();
}
/** Fingerprint of the real registry, to prove a run never wrote to it. */
function realFingerprint(): string {
  const h = createHash("sha256");
  if (!existsSync(REAL_REGISTRY)) return "absent";
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      h.update(p);
      if (e.isDirectory()) walk(p);
      else h.update(readFileSync(p));
    }
  };
  walk(REAL_REGISTRY);
  return h.digest("hex");
}
function killTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  else try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ }
}

type Session = { init?: InitMessage; result?: Record<string, unknown>; timedOut: boolean; isolation: string[]; durationMs: number; exitCode: number | null };

/** Runs one headless session, streaming its JSON lines to `transcriptFile`. Kills it on timeout or failed isolation. */
function runSession(prompt: string, transcriptFile: string, c: RunConfig & { timeoutMin: number }): Promise<Session> {
  const args = buildClaudeArgs(prompt, c, { mcpConfig: mcpFile, settings: settingsFile });
  const out = createWriteStream(transcriptFile);
  const err = createWriteStream(transcriptFile.replace(/\.jsonl$/, ".stderr.txt"));
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(claudeBin, args, { cwd: workspace, env: cleanEnv(process.env), stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    const s: Session = { timedOut: false, isolation: [], durationMs: 0, exitCode: null };
    let buf = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out.write(chunk);
      buf += chunk.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const lineText = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!lineText) continue;
        let msg: Record<string, unknown>;
        try { msg = JSON.parse(lineText); } catch { continue; }
        if (msg.type === "system" && msg.subtype === "init" && !s.init) {
          s.init = msg as InitMessage;
          s.isolation = checkInit(s.init, workspace);
          if (s.isolation.length) killTree(child.pid);
        }
        if (msg.type === "result") s.result = msg;
      }
    });
    child.stderr.pipe(err);
    const timer = setTimeout(() => { s.timedOut = true; killTree(child.pid); }, c.timeoutMin * 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      s.exitCode = code;
      s.durationMs = Date.now() - started;
      out.end(); err.end();
      resolve(s);
    });
    child.on("error", (e) => { s.isolation.push(`could not start ${claudeBin}: ${e.message}`); });
  });
}

// ---------- isolation check ----------
if (checkOnly) {
  rmSync(serverRegistry, { recursive: true, force: true });
  const before = realFingerprint();
  const prompt = 'Call forge_list once. Then answer from your context only: 1) the path and first heading line of every CLAUDE.md or memory file you were given; 2) does the phrase "Second Brain", "graphify" or "developer guide" appear anywhere in your context (yes/no, and where)?';
  const s = await runSession(prompt, path.join(transcripts, "isolation-check.jsonl"), cfg);
  console.log(`Init: model ${s.init?.model}, cwd ${s.init?.cwd}`);
  console.log(`Tools: ${(s.init?.tools ?? []).join(", ")}`);
  console.log(`Agents: ${(s.init?.agents ?? []).join(", ")}`);
  console.log(s.isolation.length ? `ISOLATION PROBLEMS:\n  ${s.isolation.join("\n  ")}` : "Init message: isolated as intended.");
  console.log(`forge server wrote to the run registry: ${existsSync(serverRegistry) ? "yes" : "NO"}; real registry unchanged: ${realFingerprint() === before ? "yes" : "NO"}`);
  console.log(`\nThe agent says:\n${String(s.result?.result ?? "(no result)")}`);
  console.log(`\nCost: $${Number(s.result?.total_cost_usd ?? 0).toFixed(4)}`);
  process.exit(s.isolation.length || !existsSync(serverRegistry) ? 1 : 0);
}

// ---------- main loop ----------
const resultsFile = path.join(runDir, "results.jsonl");
const done = new Set(existsSync(resultsFile) ? readFileSync(resultsFile, "utf8").split(/\r?\n/).filter((l) => l.trim()).map((l) => (JSON.parse(l) as TaskResult).id) : []);
const pending = tasks.filter((t) => !done.has(t.id));
console.log(`Run ${runName} (${mode}, ${cfg.model}, effort ${cfg.effort}): ${tasks.length} tasks, ${done.size} already done, ${pending.length} to go.`);
console.log(`Workspace ${workspace}\nRegistry  ${path.relative(ROOT, serverRegistry)}`);
let stopping = false;
process.on("SIGINT", () => { if (stopping) process.exit(130); stopping = true; console.error("\nStopping after the current task (Ctrl+C again to quit now; rerun to resume)."); });

for (const task of pending) {
  if (stopping) break;
  const index = allTasks.indexOf(task) + 1;
  if (mode === "baseline") {
    rmSync(serverRegistry, { recursive: true, force: true });
    mark("bench_reset", { task_id: task.id, run: runName });
  }
  mkdirSync(serverRegistry, { recursive: true });
  const fingerprint = realFingerprint();
  const toolsBefore = activeTools(serverRegistry);
  const eventsBefore = readEvents(logFile).length;
  const startedAt = new Date().toISOString();
  mark("bench_task_started", { task_id: task.id, index, run: runName, mode });

  const s = await runSession(taskPrompt(task), path.join(transcripts, `${task.id}.jsonl`), cfg);
  if (s.isolation.length) die(`\n[${task.id}] isolation check failed, run stopped (nothing recorded for this task):\n  ${s.isolation.join("\n  ")}`);
  if (realFingerprint() !== fingerprint) die(`\n[${task.id}] the real registry/ changed during the task. FORGE_REGISTRY did not reach the server; run stopped.`);

  const all = readEvents(logFile);
  // In learning mode the markers live in the same log, so leave them out of the task's events.
  const taskEvents = all.slice(eventsBefore).filter((e) => !e.event.startsWith("bench_"));
  if (mode === "baseline") for (const e of taskEvents) appendFileSync(path.join(logDir, "log.jsonl"), JSON.stringify(e) + "\n", "utf8");
  const r = s.result ?? {};
  const status = s.timedOut ? "timeout" : typeof r.subtype === "string" ? r.subtype : "no_result";
  const g = grade(task, typeof r.result === "string" ? r.result : null);
  const summary = summarizeTask(taskEvents, toolsBefore, task.id);
  const usage = (r.usage ?? {}) as Record<string, number>;
  const result: TaskResult = {
    id: task.id, index, run: runName, mode, family: task.family, build_worthy: task.build_worthy,
    pass: g.pass, reason: s.timedOut && !g.pass ? `timed out after ${cfg.timeoutMin} min` : g.reason, answer_raw: g.answerRaw, status,
    duration_ms: s.durationMs, cost_usd: Number(r.total_cost_usd ?? 0), num_turns: Number(r.num_turns ?? 0),
    usage: { input_tokens: usage.input_tokens ?? 0, output_tokens: usage.output_tokens ?? 0, cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0, cache_read_input_tokens: usage.cache_read_input_tokens ?? 0 },
    tools_before: toolsBefore, tools_after: activeTools(serverRegistry),
    ...summary, solved_by: solvedBy(g.pass, summary), started_at: startedAt,
  };
  appendFileSync(resultsFile, JSON.stringify(result) + "\n", "utf8");
  mark("bench_task_finished", { task_id: task.id, index, run: runName, mode, pass: result.pass, status, cost_usd: result.cost_usd, duration_ms: result.duration_ms, active_tools: result.tools_after.length });
  const gapText = summary.gaps.length ? summary.gaps.map((x) => x.decision).join(",") : "none";
  console.log(`[${task.id}] ${result.pass ? "PASS" : "FAIL"} ${(s.durationMs / 60_000).toFixed(1)} min $${result.cost_usd.toFixed(2)} turns ${result.num_turns} tools ${toolsBefore.length}->${result.tools_after.length} gaps ${gapText}${result.pass ? "" : ` (${result.reason})`}`);
}

const finished = existsSync(resultsFile) ? readFileSync(resultsFile, "utf8").split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l) as TaskResult) : [];
const passed = finished.filter((x) => x.pass).length;
console.log(`\n${runName}: ${passed}/${finished.length} passed, $${finished.reduce((a, x) => a + x.cost_usd, 0).toFixed(2)}, ${(finished.reduce((a, x) => a + x.duration_ms, 0) / 60_000).toFixed(1)} min.`);
console.log("Report: npm run bench:report");
