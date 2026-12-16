// Summarizes registry/log.jsonl: the numbers for your portfolio chart. The logic lives in src/metrics.ts,
// shared with the dashboard; this file only reads the log and prints.
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { computeMetrics, parseLog, DECISIONS } from "../src/metrics.js";

const file = path.resolve(process.env.FORGE_REGISTRY ?? "registry", "log.jsonl");
if (!existsSync(file)) {
  console.log(`No log yet at ${file}. Run some tasks first.`);
  process.exit(0);
}

const { events, skipped } = parseLog(readFileSync(file, "utf8"));
const m = computeMetrics(events);
const pct = (x: number | null) => `${x === null ? 0 : Math.round(100 * x)}%`;

console.log(`Tools published:        ${m.tools.published} (${m.tools.active} active, ${m.tools.deprecated} deprecated)`);
console.log(`Drafts created:         ${m.drafts}`);
console.log(`Failed publish attempts: ${m.publish.failed}`);
console.log(`Reviews:                ${m.reviews.total} (${m.reviews.rejected} requested changes)`);
console.log(`Rejected drafts:        ${m.draftsRejected}`);
console.log(`Librarian sweeps:       ${m.librarianSweeps}`);
console.log(`Tool calls:             ${m.calls.total} (${pct(m.calls.rate)} succeeded)`);
// Publish events (every version), not unique tools: published / (published + publish_failed).
console.log(`Publish success rate:   ${pct(m.publish.rate)}`);
const decisions = DECISIONS.map((d) => `${d} ${m.gaps.byDecision[d]}`).join(", ");
console.log(`Gaps reported:          ${m.gaps.total} (${decisions})`);
console.log(`Gaps without a new tool: ${m.gaps.withoutNewTool}/${m.gaps.total}` + (m.gaps.total ? ` (${pct(m.gaps.withoutNewToolRate)})` : ""));
if (skipped) console.log(`Unreadable log lines:   ${skipped} (skipped)`);
console.log("\nMost used tools:");
for (const u of m.usage.slice(0, 10)) console.log(`  ${u.tool.padEnd(30)} ${u.calls}`);
