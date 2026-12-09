import { randomUUID } from "node:crypto";
import { z } from "zod";
import { logEvent } from "../registry.js";
import { Name, ok, type Reply, type ToolDefinition } from "./shared.js";

export const DECISIONS = ["build", "extend", "compose", "skip"] as const;
export type Decision = (typeof DECISIONS)[number];

export interface Gap {
  id: string;
  decision: Decision;
  toolsConsidered: string[];
  /** The tool whose draft this gap started (set by forge_create_tool). */
  usedBy?: string;
}

// Gaps live in memory, so a gap_id is only valid in the server session that reported it.
// The id is also stored on the draft it starts, which lets fix drafts reuse it after a restart.
const gaps = new Map<string, Gap>();
export const getGap = (id: string) => gaps.get(id);

export const definition: ToolDefinition = {
  name: "forge_report_gap",
  description:
    "Record why you are (or aren't) building a tool for a step of a task, after forge_list and before delegating to tool-builder. decision: \"build\" (a new tool), \"extend\" (a new version of an existing tool), \"compose\" (combine existing tools), or \"skip\" (do it without a tool, or not worth a tool). Report compose and skip too: knowing when not to build is measured from these. Returns a gap_id; forge_create_tool requires it (decision \"build\" for a new tool, \"extend\" with the tool in tools_considered for a new version).",
  inputSchema: {
    type: "object",
    properties: {
      task: { type: "string", description: "The task (or step of it) you are working on." },
      missing_capability: { type: "string", description: "What capability the current toolset lacks, or seemed to lack." },
      decision: { type: "string", enum: [...DECISIONS] },
      tools_considered: {
        type: "array",
        items: { type: "string" },
        description: "Existing tools you looked at (may be empty). Must name the tool for \"extend\" and the tools for \"compose\".",
      },
      reason: { type: "string", description: "Why this decision, rather than the alternatives." },
      task_id: { type: "string", description: "Optional id that groups gaps of the same task (used by the benchmark)." },
    },
    required: ["task", "missing_capability", "decision", "tools_considered", "reason"],
  },
};

const NEXT: Record<Decision, string> = {
  build: "Put this gap_id in the spec for tool-builder; forge_create_tool requires it for the new tool.",
  extend: "Put this gap_id in the spec for tool-builder; forge_create_tool requires it for the new version.",
  compose: "No tool will be built. Chain the tools you considered.",
  skip: "No tool will be built.",
};

export async function handle(args: Record<string, unknown>): Promise<Reply> {
  const a = z
    .object({
      task: z.string().trim().min(3, "describe the task").max(2000),
      missing_capability: z.string().trim().min(3, "describe the missing capability").max(1000),
      decision: z.enum(DECISIONS),
      tools_considered: z.array(Name),
      reason: z.string().trim().min(10, "explain the decision").max(2000),
      task_id: z.string().trim().min(1).max(200).optional(),
    })
    .refine((g) => (g.decision !== "extend" && g.decision !== "compose") || g.tools_considered.length > 0, {
      message: 'name the existing tool(s) in tools_considered for "extend" and "compose"',
      path: ["tools_considered"],
    })
    .parse(args);
  const toolsConsidered = [...new Set(a.tools_considered)];
  const id = `gap_${randomUUID().slice(0, 8)}`;
  gaps.set(id, { id, decision: a.decision, toolsConsidered });
  await logEvent("gap_reported", {
    gap_id: id, task: a.task, missing_capability: a.missing_capability, decision: a.decision,
    tools_considered: toolsConsidered, reason: a.reason, ...(a.task_id ? { task_id: a.task_id } : {}),
  });
  return ok({ gap_id: id, decision: a.decision, next: NEXT[a.decision] });
}
