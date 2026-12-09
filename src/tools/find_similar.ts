import { z } from "zod";
import { listTools, logEvent } from "../registry.js";
import { findSimilar, type ToolProfile } from "../similarity.js";
import { Name, ok, requireMeta, type Reply, type ToolDefinition } from "./shared.js";

async function similarityProfiles(focus?: string): Promise<ToolProfile[]> {
  const tools = await listTools();
  const profiles = tools
    .filter((m) => m.published !== null && !m.deprecated)
    .map((m) => ({ name: m.name, description: m.versions[m.published!].description, inputSchema: m.versions[m.published!].inputSchema }));
  // A focus tool that only exists as a draft is compared too, so overlap can be caught before publishing.
  const f = focus ? tools.find((m) => m.name === focus) : undefined;
  if (f && !profiles.some((p) => p.name === f.name) && f.draft !== null && !f.deprecated) {
    profiles.push({ name: f.name, description: f.versions[f.draft].description, inputSchema: f.versions[f.draft].inputSchema });
  }
  return profiles;
}

export const definition: ToolDefinition = {
  name: "forge_find_similar",
  description:
    "Find published tools that likely overlap, by comparing names, descriptions and input schemas (a heuristic, not proof). Returns `pairs` (two tools that look alike, with a score and reasons) and `compositions` (a tool whose job looks covered by chaining two others). Give `name` to only check one tool (it may be a draft). Confirm any overlap by inspecting the tools' tests before acting.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: "Only report overlaps involving this tool." },
      min_score: { type: "number", minimum: 0, maximum: 1, description: "Pair score threshold. Default 0.25." },
    },
  },
};

export async function handle(args: Record<string, unknown>): Promise<Reply> {
  const a = z.object({ name: Name.optional(), min_score: z.number().min(0).max(1).optional() }).parse(args);
  if (a.name) await requireMeta(a.name);
  const result = findSimilar(await similarityProfiles(a.name), { name: a.name, minScore: a.min_score });
  await logEvent("similarity_checked", {
    scope: a.name ?? "all", pairs: result.pairs.length, compositions: result.compositions.length,
  });
  if (!result.pairs.length && !result.compositions.length) return ok("No likely overlaps found.");
  return ok({ ...result, note: "Heuristic only. Compare the tools' tests before deprecating anything." });
}
