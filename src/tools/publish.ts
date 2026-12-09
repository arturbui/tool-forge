import { getCode, getTests, logEvent, readLog, saveMeta } from "../registry.js";
import { runInSandbox } from "../sandbox.js";
import { Name, fail, ok, requireMeta, type Reply, type ToolContext, type ToolDefinition } from "./shared.js";

const LIBRARIAN_EVERY = 3;

/** New tools published since the last full forge_find_similar sweep. */
async function newToolsSinceSweep() {
  const events = await readLog();
  let n = 0;
  for (const e of events) {
    if (e.event === "similarity_checked" && e.scope === "all") n = 0;
    else if (e.event === "published" && e.new_tool === true) n++;
  }
  return n;
}

export const definition: ToolDefinition = {
  name: "forge_publish",
  description:
    "Requires an approved forge_review of the current draft. Runs the draft's tests (plus the previous version's tests, as regression tests) in the Docker sandbox. If all pass, the draft goes live as a callable tool. Otherwise returns the failure report and the draft stays a draft.",
  inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
};

export async function handle(args: Record<string, unknown>, ctx: ToolContext): Promise<Reply> {
  const name = Name.parse(args.name);
  const meta = await requireMeta(name);
  const draft = meta.draft;
  if (draft === null) return fail(`"${name}" has no open draft.`);
  const newTests = await getTests(name, draft);
  if (newTests.length < 3) return fail(`Draft v${draft} has ${newTests.length} tests; add at least 3 with forge_add_tests first.`);
  const maxTests = meta.versions[draft].maxTests ?? 0;
  if (newTests.length < maxTests) {
    return fail(
      `Draft v${draft} of "${name}" has ${newTests.length} tests but had ${maxTests} earlier, and they were not removed with ` +
        `forge_remove_tests. Re-add the missing tests, or remove them explicitly with a reason if dropping them is intended.`,
    );
  }
  const review = meta.versions[draft].review;
  if (!review) return fail(`Draft v${draft} of "${name}" has not been reviewed. It needs an approved forge_review first.`);
  if (!review.approved) return fail(`Draft v${draft} of "${name}" was rejected in review. Submit a new draft that addresses:\n${review.notes}`);

  // Regression: the new version must also pass the tests of the version it replaces.
  const oldTests = meta.published !== null
    ? (await getTests(name, meta.published)).map((t) => ({ ...t, name: `[regression v${meta.published}] ${t.name}` }))
    : [];
  const code = await getCode(name, draft);
  const report = await runInSandbox({ mode: "test", code, tests: [...newTests, ...oldTests] });
  meta.versions[draft].lastTestReport = report;

  const passed = report.ok && report.passed === report.total;
  if (!passed) {
    await saveMeta(meta);
    await logEvent("publish_failed", { tool: name, version: draft, passed: report.passed, total: report.total, error: report.error });
    return fail(`Draft v${draft} of "${name}" did NOT pass. It stays a draft.`, report);
  }

  const newTool = meta.published === null;
  if (meta.published !== null) meta.versions[meta.published].status = "superseded";
  meta.versions[draft].status = "published";
  meta.versions[draft].publishedAt = new Date().toISOString();
  meta.published = draft;
  meta.draft = null;
  await saveMeta(meta);
  await logEvent("published", { tool: name, version: draft, tests: report.total, new_tool: newTool });
  await ctx.notifyToolListChanged();
  const sinceSweep = await newToolsSinceSweep();
  return ok(
    `Published "${name}" v${draft} (${report.total}/${report.total} tests passed). It is now callable as "${name}" or via forge_run.` +
      (sinceSweep >= LIBRARIAN_EVERY
        ? ` ${sinceSweep} new tools have been published since the last librarian sweep: delegate to tool-librarian now.`
        : ""),
  );
}
