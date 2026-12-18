// How the benchmark runner starts Claude Code, as pure functions so the e2e test can check them without calling Claude.
//
// Isolation: a benchmark run must see only the playground's instructions, agents, settings and our forge MCP server.
// Measured on Claude Code 2.1.x (see DEVLOG): `--setting-sources project` alone does NOT keep ~/.claude/CLAUDE.md out,
// and running inside the repo also loads the repo's developer CLAUDE.md (parent folders are searched) and git status.
// So the runner (1) runs from a copy of the playground outside the repo, (2) excludes the user's CLAUDE.md with the
// claudeMdExcludes setting, (3) uses only project settings, (4) uses only the MCP config it writes, (5) drops the
// parent Claude process's CLAUDE*/MCP_* environment, and (6) checks the session's init message before trusting a task.
// The playground's permissions (allow mcp__forge, deny Bash/Write/Edit/...) are passed in the --settings file too:
// allow rules in the project settings of a folder Claude Code hasn't been told to trust are not applied in -p mode.
import os from "node:os";
import path from "node:path";

export type RunConfig = {
  model: string;
  effort: string;
  maxTurns: number;
  maxBudgetUsd: number;
};

/** Built-in tools the agent may have. Bash/Write/Edit are also denied by the playground settings. */
export const BUILTIN_TOOLS = ["Read", "Glob", "Grep", "Task", "ToolSearch"];
export const REQUIRED_AGENTS = ["tool-builder", "tool-tester", "tool-reviewer", "tool-librarian"];

export type Permissions = { allow?: string[]; deny?: string[] };

/** The settings passed with --settings: keeps the user's global CLAUDE.md (and any listed others) out of context,
 *  and carries the playground's permission rules. */
export function isolationSettings(extraExcludes: string[] = [], home = os.homedir(), permissions: Permissions = {}) {
  return { claudeMdExcludes: [path.join(home, ".claude", "CLAUDE.md"), ...extraExcludes], permissions: { allow: permissions.allow ?? [], deny: permissions.deny ?? [] } };
}

export function buildClaudeArgs(prompt: string, cfg: RunConfig, files: { mcpConfig: string; settings: string }): string[] {
  return [
    "-p", prompt,
    "--model", cfg.model,
    "--effort", cfg.effort,
    "--max-turns", String(cfg.maxTurns),
    "--max-budget-usd", String(cfg.maxBudgetUsd),
    "--setting-sources", "project",
    "--settings", files.settings,
    "--strict-mcp-config",
    "--mcp-config", files.mcpConfig,
    "--tools", BUILTIN_TOOLS.join(","),
    "--disable-slash-commands",
    "--permission-prompts", "none",
    "--no-session-persistence",
    "--output-format", "stream-json",
    "--verbose",
  ];
}

/** The parent environment minus anything a surrounding Claude Code session put there (desktop app, SDK, nested
 *  sessions), plus the switches the benchmark needs. Credentials the user set on purpose are kept. */
export function cleanEnv(parent: NodeJS.ProcessEnv): Record<string, string> {
  const keep = new Set(["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"]);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(parent)) {
    if (v === undefined) continue;
    if (/^(CLAUDE|MCP_)/i.test(k) && !keep.has(k.toUpperCase())) continue;
    if (k.toUpperCase() === "FORGE_REGISTRY") continue; // set explicitly per run, never inherited
    env[k] = v;
  }
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
  return env;
}

/** The MCP config for one run: only the forge server, pointed at the run's registry. */
export function mcpConfig(serverJs: string, registry: string) {
  return { mcpServers: { forge: { command: "node", args: [serverJs], env: { FORGE_REGISTRY: registry } } } };
}

/** Refuses a registry that is, or is inside, the project's real registry/ folder. */
export function assertSafeRegistry(registry: string, realRegistry: string) {
  const rel = path.relative(path.resolve(realRegistry), path.resolve(registry));
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
    throw new Error(`Refusing to use ${registry}: it is the real registry (or inside it). Benchmark runs need their own FORGE_REGISTRY.`);
  }
}

/** Folders whose CLAUDE.md Claude Code would load for a session started in `dir` (the folder and its parents). */
export function ancestorDirs(dir: string): string[] {
  const out: string[] = [];
  let d = path.resolve(dir);
  for (;;) {
    out.push(d);
    const up = path.dirname(d);
    if (up === d) return out;
    d = up;
  }
}

export type InitMessage = { type?: string; subtype?: string; cwd?: string; tools?: string[]; mcp_servers?: { name: string; status: string }[]; agents?: string[]; model?: string };

/** Problems with a session's init message (empty when isolated as intended). */
export function checkInit(init: InitMessage | undefined, workspace: string): string[] {
  if (!init) return ["no init message in the stream"];
  const problems: string[] = [];
  const servers = init.mcp_servers ?? [];
  if (servers.length !== 1 || servers[0].name !== "forge") problems.push(`MCP servers should be only "forge", got ${JSON.stringify(servers.map((s) => s.name))}`);
  else if (servers[0].status !== "connected") problems.push(`forge MCP server status: ${servers[0].status}`);
  const extra = (init.tools ?? []).filter((t) => !BUILTIN_TOOLS.includes(t) && !t.startsWith("mcp__forge__"));
  if (extra.length) problems.push(`unexpected tools: ${extra.join(", ")}`);
  if (!(init.tools ?? []).includes("mcp__forge__forge_list")) problems.push("forge tools missing from the tool list");
  const missing = REQUIRED_AGENTS.filter((a) => !(init.agents ?? []).includes(a));
  if (missing.length) problems.push(`playground subagents missing: ${missing.join(", ")}`);
  if (init.cwd && path.resolve(init.cwd).toLowerCase() !== path.resolve(workspace).toLowerCase()) problems.push(`cwd is ${init.cwd}, expected the workspace`);
  return problems;
}

/** The message for one task. The agent must use the id as task_id and end with a parseable answer line. */
export function taskPrompt(task: { id: string; prompt: string; answer_format: string }): string {
  return [
    `Benchmark task ${task.id}. Use "${task.id}" as task_id in every forge_report_gap call for this task.`,
    "Nobody will answer questions during this task: decide on your own and finish it. Paths are relative to this folder.",
    "",
    task.prompt,
    "",
    "After your usual short report, end your reply with exactly one final line:",
    "ANSWER: <JSON value>",
    `where the value is ${task.answer_format}. Put nothing after that line.`,
  ].join("\n");
}
