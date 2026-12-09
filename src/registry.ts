import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TestCase } from "./sandbox.js";

// registry/ lives next to dist/ and src/, regardless of where the server is launched from.
const ROOT = path.resolve(
  process.env.FORGE_REGISTRY ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "registry"),
);
const LOG_FILE = path.join(ROOT, "log.jsonl");

export const NAME_RE = /^[a-z][a-z0-9_]{2,40}$/;

export type VersionStatus = "draft" | "published" | "rejected" | "superseded" | "deprecated";

export interface VersionInfo {
  version: number;
  status: VersionStatus;
  description: string;
  inputSchema: Record<string, unknown>;
  createdAt: string;
  publishedAt?: string;
  rejectReason?: string;
  lastTestReport?: unknown;
  /** Set when forge_inspect shows this version's code; a review is only accepted after that. */
  inspectedAt?: string;
  /**
   * Most tests this draft has ever had (carried over to fix drafts). Only
   * forge_remove_tests (deliberate, with a logged reason) lowers it; forge_publish refuses a draft below it.
   */
  maxTests?: number;
  /** The forge_report_gap that justified this draft (fix drafts reuse their predecessor's). */
  gapId?: string;
  /** Latest review of this version. Code is immutable per version, so a new draft starts unreviewed. */
  review?: Review;
}

export interface Review {
  approved: boolean;
  notes: string;
  reviewedAt: string;
}

export interface ToolMeta {
  name: string;
  published: number | null; // version currently live
  draft: number | null;     // version being worked on
  versions: Record<string, VersionInfo>;
  calls: number;
  failures: number;
  /** Set when the tool is retired: hidden from tool lists, still callable through forge_run. */
  deprecated?: Deprecation;
}

export interface Deprecation {
  at: string;
  /** Self-reported by the caller (e.g. "tool-librarian"); the server can't verify identity. */
  by: string;
  reason: string;
  replacedBy: string[];
  /** The published version at the time of deprecation. */
  version: number;
}

const toolDir = (name: string) => path.join(ROOT, name);
const versionDir = (name: string, v: number) => path.join(toolDir(name), `v${v}`);

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

async function writeJson(file: string, data: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 2), "utf8");
}

/** Append-only event log: the raw data for "tools over time" / "success rate over time" charts. */
export async function logEvent(event: string, data: Record<string, unknown> = {}) {
  await fs.mkdir(ROOT, { recursive: true });
  await fs.appendFile(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), event, ...data }) + "\n", "utf8");
}

export async function readLog(): Promise<Record<string, unknown>[]> {
  try {
    const raw = await fs.readFile(LOG_FILE, "utf8");
    return raw.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

export async function getMeta(name: string): Promise<ToolMeta | null> {
  return readJson<ToolMeta>(path.join(toolDir(name), "meta.json"));
}

export async function saveMeta(meta: ToolMeta) {
  await writeJson(path.join(toolDir(meta.name), "meta.json"), meta);
}

export async function listTools(): Promise<ToolMeta[]> {
  await fs.mkdir(ROOT, { recursive: true });
  const entries = await fs.readdir(ROOT, { withFileTypes: true });
  const metas = await Promise.all(entries.filter((e) => e.isDirectory()).map((e) => getMeta(e.name)));
  return metas.filter((m): m is ToolMeta => m !== null).sort((a, b) => a.name.localeCompare(b.name));
}

export async function getCode(name: string, v: number): Promise<string> {
  return fs.readFile(path.join(versionDir(name, v), "tool.ts"), "utf8");
}

export async function getTests(name: string, v: number): Promise<TestCase[]> {
  return (await readJson<TestCase[]>(path.join(versionDir(name, v), "tests.json"))) ?? [];
}

export async function saveTests(name: string, v: number, tests: TestCase[]) {
  await writeJson(path.join(versionDir(name, v), "tests.json"), tests);
}

/** Creates a new draft version (v1 for a new tool, vN+1 for an improvement). Replaces any open draft. */
export async function createDraft(
  name: string,
  description: string,
  inputSchema: Record<string, unknown>,
  code: string,
): Promise<ToolMeta> {
  const meta: ToolMeta = (await getMeta(name)) ?? {
    name, published: null, draft: null, versions: {}, calls: 0, failures: 0,
  };
  if (meta.draft !== null) {
    meta.versions[meta.draft].status = "rejected";
    meta.versions[meta.draft].rejectReason = "replaced by a newer draft";
  }
  const v = Math.max(0, ...Object.keys(meta.versions).map(Number)) + 1;
  await fs.mkdir(versionDir(name, v), { recursive: true });
  await fs.writeFile(path.join(versionDir(name, v), "tool.ts"), code, "utf8");
  meta.versions[v] = { version: v, status: "draft", description, inputSchema, createdAt: new Date().toISOString() };
  meta.draft = v;
  await saveMeta(meta);
  return meta;
}
