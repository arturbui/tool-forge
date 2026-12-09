import { Name, callPublished, type Reply, type ToolDefinition } from "./shared.js";

export const definition: ToolDefinition = {
  name: "forge_run",
  description:
    "Call a published tool by name, including a deprecated one. Use this if a freshly published tool doesn't appear in your tool list yet.",
  inputSchema: {
    type: "object",
    properties: { name: { type: "string" }, input: { type: "object" } },
    required: ["name", "input"],
  },
};

export async function handle(args: Record<string, unknown>): Promise<Reply> {
  const name = Name.parse(args.name);
  return callPublished(name, args.input ?? {});
}
