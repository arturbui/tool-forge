// Generates dashboard/sample-log.jsonl: a SYNTHETIC log for demoing the dashboard (npm run dashboard -- --sample).
// None of it happened. It exists so every panel has something to show: all four gap decisions, failed
// publishes, rejected reviews, an abandoned tool, a deprecation that closes an open draft, and failing calls.
// Deterministic: rerun with `npx tsx dashboard/make-sample-log.ts` after changing it.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
let t = Date.parse("2026-11-02T09:00:00Z");
const tick = (min: number) => { t += Math.round(min * 60_000 * (0.6 + rand() * 0.8)); };
const out: object[] = [];
const ev = (event: string, data: object = {}) => { tick(0.7); out.push({ ts: new Date(t).toISOString(), event, ...data }); };

let gapN = 0;
const versions = new Map<string, number>();
const gap = (decision: string, task: string, tools_considered: string[] = []) => {
  const gap_id = `gap_${String(++gapN).padStart(3, "0")}`;
  ev("gap_reported", { gap_id, task, missing_capability: task, decision, tools_considered, reason: "synthetic sample", task_id: `sample-${gapN}` });
  return gap_id;
};
const callTool = (tool: string, n: number, failRate = 0) => {
  for (let i = 0; i < n; i++) {
    const ok = rand() >= failRate;
    ev("call", { tool, version: versions.get(tool) ?? 1, ok, ...(ok ? {} : { error: "Invalid input (synthetic)" }) });
  }
};
/** One draft-review-publish cycle. rejections: reviews that ask for changes; failures: failed publishes. */
const ship = (tool: string, gap_id: string, { rejections = 0, failures = 0, abandon = false } = {}) => {
  const isNew = !versions.has(tool);
  let v = (versions.get(tool) ?? 0) + 1;
  let tests = 8 + Math.floor(rand() * 20);
  const draft = () => { ev("draft_created", { tool, version: v, gap_id }); ev("tests_added", { tool, version: v, count: tests, mode: "append", total: tests, added: tests, replaced: 0 }); };
  draft();
  for (let i = 0; i < rejections; i++) {
    ev("reviewed", { tool, version: v, approved: false, notes: "Requested changes (synthetic): edge case not handled." });
    v++; tests += 3; draft();
  }
  ev("reviewed", { tool, version: v, approved: true, notes: "Approved (synthetic)." });
  for (let i = 0; i < failures; i++) {
    ev("publish_failed", { tool, version: v, passed: tests - 1 - i, total: tests, error: "1 test failed (synthetic)" });
    if (abandon && i === failures - 1) return;
    v++; tests += 2; draft();
    ev("reviewed", { tool, version: v, approved: true, notes: "Approved fix (synthetic)." });
  }
  ev("published", { tool, version: v, tests, new_tool: isNew });
  versions.set(tool, v);
};
const nextTask = (gapMin = 25) => tick(gapMin);

// Day 1: from zero tools, mostly building.
ship("parse_csv", gap("build", "Read a CSV file into rows")); callTool("parse_csv", 3); nextTask();
ship("rows_to_markdown_table", gap("build", "Render rows as a Markdown table"), { rejections: 1, failures: 1 }); callTool("rows_to_markdown_table", 2); nextTask();
gap("compose", "CSV to Markdown", ["parse_csv", "rows_to_markdown_table"]); callTool("parse_csv", 2); callTool("rows_to_markdown_table", 2); nextTask();
ship("group_aggregate", gap("build", "Sum a column per group")); callTool("parse_csv", 1); callTool("group_aggregate", 2, 0.2); nextTask();
ship("sort_rows", gap("build", "Sort rows by a key")); callTool("sort_rows", 2); nextTask();
gap("skip", "Fetch today's exchange rates (needs network)"); nextTask();
ship("slugify", gap("build", "Make URL slugs"), { rejections: 2 }); callTool("slugify", 4); nextTask();
ship("make_slug", gap("build", "Turn titles into slugs")); callTool("make_slug", 1); nextTask(10);
ev("similarity_checked", { scope: "all", pairs: 3, compositions: 1 });
ev("draft_created", { tool: "make_slug", version: 2, gap_id: gap("extend", "Slugs with a max length", ["make_slug"]) });
ev("rejected", { tool: "make_slug", version: 2, reason: "tool deprecated" });
ev("deprecated", { tool: "make_slug", version: 1, by: "tool-librarian", reason: "Duplicate of slugify (synthetic).", replaced_by: ["slugify"] });
ev("call", { tool: "make_slug", version: 1, ok: true, deprecated: true });
t += 14 * 3600_000;

// Day 2: more reuse, some extending, one tool that never makes it.
gap("compose", "Revenue per region", ["parse_csv", "group_aggregate", "sort_rows"]); callTool("parse_csv", 2); callTool("group_aggregate", 2); callTool("sort_rows", 2); nextTask();
ship("sort_rows", gap("extend", "Top N rows", ["sort_rows"])); callTool("sort_rows", 3); nextTask();
ship("parse_dates", gap("build", "Parse dates in many formats"), { failures: 2 }); callTool("parse_dates", 5, 0.3); nextTask();
ship("timezone_convert", gap("build", "Convert times between zones"), { failures: 2, abandon: true }); nextTask();
gap("skip", "Send the report by email (side effect)"); nextTask();
ship("word_count", gap("build", "Count words in text")); callTool("word_count", 3); nextTask();
gap("compose", "Slug every title in a CSV", ["parse_csv", "slugify"]); callTool("parse_csv", 1); callTool("slugify", 6); nextTask();
ship("parse_csv", gap("extend", "CSV with a semicolon delimiter", ["parse_csv"]), { rejections: 1 }); callTool("parse_csv", 3); nextTask();
ship("add_computed_field", gap("build", "Add a computed column")); callTool("add_computed_field", 3, 0.1); nextTask();
t += 15 * 3600_000;

// Day 3: almost no building.
gap("compose", "Average price per category", ["parse_csv", "add_computed_field", "group_aggregate"]); callTool("parse_csv", 2); callTool("add_computed_field", 2); callTool("group_aggregate", 3); nextTask();
gap("compose", "Monthly totals", ["parse_csv", "parse_dates", "group_aggregate"]); callTool("parse_dates", 4, 0.25); callTool("group_aggregate", 2); nextTask();
ship("rows_to_markdown_table", gap("extend", "Right-align numeric columns", ["rows_to_markdown_table"])); callTool("rows_to_markdown_table", 3); nextTask();
gap("skip", "Summarize a PDF (out of scope for pure functions)"); nextTask();
gap("compose", "Word counts per row", ["parse_csv", "word_count"]); callTool("parse_csv", 1); callTool("word_count", 5); nextTask();
ev("similarity_checked", { scope: "all", pairs: 2, compositions: 2 });
ship("diff_rows", gap("build", "Compare two tables"), { failures: 1 }); callTool("diff_rows", 2, 0.5); nextTask();
gap("compose", "Top 5 regions as Markdown", ["parse_csv", "group_aggregate", "sort_rows", "rows_to_markdown_table"]);
callTool("parse_csv", 1); callTool("group_aggregate", 1); callTool("sort_rows", 1); callTool("rows_to_markdown_table", 1);

const file = fileURLToPath(new URL("./sample-log.jsonl", import.meta.url));
writeFileSync(file, out.map((e) => JSON.stringify(e)).join("\n") + "\n");
console.log(`Wrote ${out.length} synthetic events to ${file}`);
