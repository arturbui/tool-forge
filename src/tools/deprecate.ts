import { z } from "zod";
import { getMeta, logEvent, saveMeta } from "../registry.js";
import { Name, fail, ok, requireMeta, type Reply, type ToolContext, type ToolDefinition } from "./shared.js";

export const definition: ToolDefinition = {
  name: "forge_deprecate",
  description:
    "Retire a published tool in favour of one or more published replacements. The tool disappears from the tool list and forge_list, but stays callable through forge_run so old logs keep their meaning. Refused if any replacement doesn't exist, isn't published, or is itself deprecated. Any open draft of the tool is rejected.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string" },
      reason: { type: "string", description: "Why the replacements fully cover this tool." },
      replaced_by: { type: "array", items: { type: "string" }, minItems: 1 },
      deprecated_by: { type: "string", description: 'Who is deprecating it, e.g. "tool-librarian". Default "unspecified".' },
    },
    required: ["name", "reason", "replaced_by"],
  },
};

export async function handle(args: Record<string, unknown>, ctx: ToolContext): Promise<Reply> {
  const a = z
    .object({
      name: Name,
      reason: z.string().trim().min(10, "explain why the replacements cover this tool"),
      replaced_by: z.array(Name).min(1, "name at least one replacement"),
      deprecated_by: z.string().trim().min(1).max(60).optional(),
    })
    .parse(args);
  const meta = await requireMeta(a.name);
  if (meta.deprecated) return fail(`"${a.name}" is already deprecated.`);
  if (meta.published === null) return fail(`"${a.name}" was never published; use forge_reject for an unpublished draft.`);
  const replacements = [...new Set(a.replaced_by)];
  for (const r of replacements) {
    if (r === a.name) return fail(`"${a.name}" cannot replace itself.`);
    const rm = await getMeta(r);
    if (!rm) return fail(`Replacement "${r}" does not exist.`);
    if (rm.published === null) return fail(`Replacement "${r}" is not published.`);
    if (rm.deprecated) return fail(`Replacement "${r}" is itself deprecated.`);
  }
  if (meta.draft !== null) {
    const d = meta.draft;
    meta.versions[d].status = "rejected";
    meta.versions[d].rejectReason = "tool deprecated";
    meta.draft = null;
    await logEvent("rejected", { tool: a.name, version: d, reason: "tool deprecated" });
  }
  const by = a.deprecated_by ?? "unspecified";
  meta.versions[meta.published].status = "deprecated";
  meta.deprecated = { at: new Date().toISOString(), by, reason: a.reason, replacedBy: replacements, version: meta.published };
  await saveMeta(meta);
  await logEvent("deprecated", { tool: a.name, version: meta.published, by, reason: a.reason, replaced_by: replacements });
  await ctx.notifyToolListChanged();
  return ok(`Deprecated "${a.name}" in favour of ${replacements.join(" + ")}. It is hidden from the tool list but still callable through forge_run.`);
}
