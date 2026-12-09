// Summarizes registry/log.jsonl: the numbers for your portfolio chart.
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const file = path.resolve(process.env.FORGE_REGISTRY ?? "registry", "log.jsonl");
if (!existsSync(file)) {
  console.log(`No log yet at ${file}. Run some tasks first.`);
  process.exit(0);
}

type Ev = {
  ts: string; event: string; tool?: string; ok?: boolean; approved?: boolean;
  version?: number; gap_id?: string; decision?: string; new_tool?: boolean;
};
const events: Ev[] = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const count = (e: string) => events.filter((x) => x.event === e).length;

const published = new Set(events.filter((e) => e.event === "published").map((e) => e.tool));
const calls = events.filter((e) => e.event === "call");
const okCalls = calls.filter((c) => c.ok).length;

const byTool = new Map<string, number>();
for (const c of calls) byTool.set(c.tool!, (byTool.get(c.tool!) ?? 0) + 1);

const deprecated = new Set(events.filter((e) => e.event === "deprecated").map((e) => e.tool));
const active = [...published].filter((t) => !deprecated.has(t)).length;

console.log(`Tools published:        ${published.size} (${active} active, ${deprecated.size} deprecated)`);
console.log(`Drafts created:         ${count("draft_created")}`);
console.log(`Failed publish attempts: ${count("publish_failed")}`);
const reviews = events.filter((e) => e.event === "reviewed");
console.log(`Reviews:                ${reviews.length} (${reviews.filter((r) => !r.approved).length} requested changes)`);
console.log(`Rejected drafts:        ${count("rejected")}`);
console.log(`Librarian sweeps:       ${events.filter((e) => e.event === "similarity_checked" && (e as { scope?: string }).scope === "all").length}`);
console.log(`Tool calls:             ${calls.length} (${calls.length ? Math.round((100 * okCalls) / calls.length) : 0}% succeeded)`);
console.log(`Publish success rate:   ${published.size ? Math.round((100 * published.size) / (published.size + count("publish_failed"))) : 0}%`);
// Gaps: why the agent built, extended, composed or skipped. A gap "led to a new tool" if a draft it
// justified (or a fix draft reusing it) was published as a brand-new tool.
const gaps = events.filter((e) => e.event === "gap_reported");
const decisions = ["build", "extend", "compose", "skip"].map((d) => `${d} ${gaps.filter((g) => g.decision === d).length}`).join(", ");
const gapOfDraft = new Map(events.filter((e) => e.event === "draft_created" && e.gap_id).map((e) => [`${e.tool}@${e.version}`, e.gap_id!]));
const ledToNewTool = new Set(events.filter((e) => e.event === "published" && e.new_tool === true)
  .map((e) => gapOfDraft.get(`${e.tool}@${e.version}`)).filter((g) => g !== undefined));
const noNewTool = gaps.filter((g) => !ledToNewTool.has(g.gap_id!)).length;
console.log(`Gaps reported:          ${gaps.length} (${decisions})`);
console.log(`Gaps without a new tool: ${noNewTool}/${gaps.length}` + (gaps.length ? ` (${Math.round((100 * noNewTool) / gaps.length)}%)` : ""));
console.log("\nMost used tools:");
for (const [tool, n] of [...byTool].sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(`  ${tool.padEnd(30)} ${n}`);
