import { z } from "zod";
import { createDraft, getMeta, getTests, logEvent, saveMeta, saveTests, type ToolMeta } from "../registry.js";
import { getGap } from "./report_gap.js";
import { Name, fail, ok, type Reply, type ToolDefinition } from "./shared.js";

export const definition: ToolDefinition = {
  name: "forge_create_tool",
  description:
    "Create a new tool, or a new draft version of an existing one. Requires the gap_id from forge_report_gap: decision \"build\" for a new tool, \"extend\" (with the tool in tools_considered) for a new version; a fix draft reuses the gap of the draft it replaces. `code` is a TypeScript module whose default export is a pure function (input) => output. No imports of fs/net/child_process: the sandbox has no network and no writable disk. Only erasable TS syntax (no enums/namespaces). The input object matches `input_schema`; the output must be JSON-serializable.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: "snake_case, 3-41 chars, must not start with forge_" },
      description: { type: "string", description: "What the tool does, when to use it, and what it returns." },
      input_schema: { type: "object", description: "JSON Schema (type: object) for the tool's input." },
      code: { type: "string" },
      gap_id: { type: "string", description: "From forge_report_gap, given to you in the spec." },
    },
    required: ["name", "description", "input_schema", "code", "gap_id"],
  },
};

/** Why `gapId` can't justify a new draft of `name`, or null if it can. */
function gapProblem(gapId: string, name: string, before: ToolMeta | null): string | null {
  // A fix draft replaces the open draft that this gap started; allowed even after a server restart.
  if (before?.draft != null && before.versions[before.draft].gapId === gapId) return null;
  const gap = getGap(gapId);
  if (!gap) {
    return `Unknown gap_id "${gapId}". A gap is only valid in the server session that reported it: call forge_report_gap again.`;
  }
  if (gap.usedBy) {
    return `Gap ${gapId} was already used for "${gap.usedBy}"` +
      (gap.usedBy === name ? " and that draft is no longer open" : "") +
      `. Only a fix draft of the draft it started can reuse it; report a new gap for this one.`;
  }
  if (before?.published != null) {
    if (gap.decision !== "extend") {
      return `"${name}" already has a published version, so a new version needs a gap with decision "extend"; ${gapId} has decision "${gap.decision}".`;
    }
    if (!gap.toolsConsidered.includes(name)) {
      return `Gap ${gapId} decided to extend, but its tools_considered (${gap.toolsConsidered.join(", ")}) doesn't include "${name}".`;
    }
  } else if (gap.decision !== "build") {
    return `"${name}" is a new tool, so it needs a gap with decision "build"; ${gapId} has decision "${gap.decision}".`;
  }
  return null;
}

export async function handle(args: Record<string, unknown>): Promise<Reply> {
  const a = z
    .object({
      name: Name.refine((n) => !n.startsWith("forge_"), "names starting with forge_ are reserved"),
      description: z.string().min(10),
      input_schema: z.record(z.string(), z.unknown()).refine((s) => s.type === "object", 'input_schema must have type: "object"'),
      code: z.string().min(1).max(50_000),
      gap_id: z.string().trim().min(1).optional(),
    })
    .parse(args);
  const before = await getMeta(a.name);
  if (before?.deprecated) {
    return fail(`"${a.name}" is deprecated; improve ${before.deprecated.replacedBy.join(" or ")} instead.`);
  }
  if (!a.gap_id) {
    return fail("forge_create_tool needs a gap_id. The main agent records the decision with forge_report_gap and passes the gap_id in the spec.");
  }
  const problem = gapProblem(a.gap_id, a.name, before);
  if (problem) return fail(problem);

  const carriedTests = before?.draft != null ? await getTests(a.name, before.draft) : [];
  const carriedMax = before?.draft != null ? before.versions[before.draft].maxTests : undefined;
  const meta = await createDraft(a.name, a.description, a.input_schema, a.code);
  if (carriedTests.length) await saveTests(a.name, meta.draft!, carriedTests);
  // The high-water mark travels with the tests, so a fix draft can't quietly lose any either.
  const max = Math.max(carriedMax ?? 0, carriedTests.length);
  if (max > 0) meta.versions[meta.draft!].maxTests = max;
  meta.versions[meta.draft!].gapId = a.gap_id;
  await saveMeta(meta);
  const gap = getGap(a.gap_id);
  if (gap) gap.usedBy = a.name;
  await logEvent("draft_created", { tool: a.name, version: meta.draft, gap_id: a.gap_id });
  return ok(
    `Draft v${meta.draft} of "${a.name}" saved.` +
      (carriedTests.length
        ? ` Carried over ${carriedTests.length} tests from the previous draft. Call forge_publish to re-run them.`
        : " Next: tests must be added with forge_add_tests (by the tester, without seeing this code), then forge_publish."),
  );
}
