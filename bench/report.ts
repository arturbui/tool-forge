// Benchmark report: reads bench/runs/<run>/results.jsonl for a learning and a baseline run and writes Markdown.
//   npm run bench:report                                   (runs "learning" and "baseline", prints to the terminal)
//   npm run bench:report -- --learning L --baseline B --out bench/results/full.md
// Either run may be missing; the report says so. The logic is in bench/lib/report.ts (pure, tested by npm test).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildReport, type Mode, type RunData, type TaskResult } from "./lib/report.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const opt = (name: string, def?: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def; };

function load(name: string, mode: Mode): RunData | null {
  const dir = path.join(ROOT, "bench", "runs", name);
  const file = path.join(dir, "results.jsonl");
  if (!existsSync(file)) { console.error(`No results for run "${name}" (${path.relative(ROOT, file)}).`); return null; }
  const results = readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l) as TaskResult);
  const config = existsSync(path.join(dir, "run.json")) ? JSON.parse(readFileSync(path.join(dir, "run.json"), "utf8")) : {};
  if (config.mode && config.mode !== mode) console.error(`Warning: run "${name}" was a ${config.mode} run, shown as ${mode}.`);
  return { name, mode, config, results };
}

const runs = [load(opt("learning", "learning")!, "learning"), load(opt("baseline", "baseline")!, "baseline")].filter((r): r is RunData => r !== null);
if (!runs.length) { console.error("Nothing to report. Run npm run bench first."); process.exit(1); }
const md = buildReport(runs, { title: opt("title"), every: Number(opt("every", "10")), generatedAt: new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC" });
const out = opt("out");
if (out) {
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  writeFileSync(path.resolve(out), md, "utf8");
  console.log(`Wrote ${out}`);
} else console.log(md);
