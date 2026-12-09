import { z } from "zod";
import { logEvent, saveMeta } from "../registry.js";
import { Name, fail, ok, requireMeta, type Reply, type ToolDefinition } from "./shared.js";

export const definition: ToolDefinition = {
  name: "forge_reject",
  description: "Abandon a tool's current draft, with a reason (kept in the log).",
  inputSchema: {
    type: "object",
    properties: { name: { type: "string" }, reason: { type: "string" } },
    required: ["name", "reason"],
  },
};

export async function handle(args: Record<string, unknown>): Promise<Reply> {
  const name = Name.parse(args.name);
  const reason = z.string().min(3).parse(args.reason);
  const meta = await requireMeta(name);
  if (meta.draft === null) return fail(`"${name}" has no open draft.`);
  meta.versions[meta.draft].status = "rejected";
  meta.versions[meta.draft].rejectReason = reason;
  const v = meta.draft;
  meta.draft = null;
  await saveMeta(meta);
  await logEvent("rejected", { tool: name, version: v, reason });
  return ok(`Rejected draft v${v} of "${name}".`);
}
