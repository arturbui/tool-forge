import { z } from "zod";
import { logEvent, saveMeta } from "../registry.js";
import { Name, fail, ok, requireMeta, type Reply, type ToolDefinition } from "./shared.js";

export const definition: ToolDefinition = {
  name: "forge_review",
  description:
    "Record a code review of a tool's current draft: approved, or changes requested with notes. Only accepted after the draft's code has been read with forge_inspect. forge_publish requires an approved review of the current draft; a new draft needs a new review.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string" },
      approved: { type: "boolean" },
      notes: { type: "string", description: "Findings: what was checked, and for a rejection, what must change." },
    },
    required: ["name", "approved", "notes"],
  },
};

export async function handle(args: Record<string, unknown>): Promise<Reply> {
  const a = z
    .object({ name: Name, approved: z.boolean(), notes: z.string().trim().min(3, "notes are required") })
    .parse(args);
  const meta = await requireMeta(a.name);
  const v = meta.draft;
  if (v === null) return fail(`"${a.name}" has no open draft to review.`);
  if (!meta.versions[v].inspectedAt) {
    return fail(`Read draft v${v} of "${a.name}" with forge_inspect before reviewing it.`);
  }
  meta.versions[v].review = { approved: a.approved, notes: a.notes, reviewedAt: new Date().toISOString() };
  await saveMeta(meta);
  await logEvent("reviewed", { tool: a.name, version: v, approved: a.approved, notes: a.notes });
  return ok(
    a.approved
      ? `Approved draft v${v} of "${a.name}". It can now be published with forge_publish.`
      : `Changes requested on draft v${v} of "${a.name}". It cannot be published; the builder must submit a new draft.`,
  );
}
