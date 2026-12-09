// Summarizes registry/log.jsonl: the numbers for your portfolio chart.
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const file = path.resolve(process.env.FORGE_REGISTRY ?? "registry", "log.jsonl");
if (!existsSync(file)) {
  console.log(`No log yet at ${file}. Run some tasks first.`);
  process.exit(0);
}

type Ev = { ts: string; event: string; tool?: string; ok?: boolean; approved?: boolean };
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
console.log("\nMost used tools:");
for (const [tool, n] of [...byTool].sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(`  ${tool.padEnd(30)} ${n}`);
