// Turns the event log (registry/log.jsonl) into the numbers behind the dashboard and `npm run stats`.
// Pure: no I/O. Callers read the file and pass its text to parseLog, then the events to computeMetrics.
// It only reads the log format described in the README; it must cope with old and partial logs:
// events from before a field existed (new_tool, gap_id), unknown events, and a log that starts mid-run.
// Benchmark runs (bench/run.ts) add marker events: bench_task_started, bench_task_finished and, in baseline mode,
// bench_reset (the registry was wiped before a task). They feed the per-task series and reset the tool count.

export type LogEvent = {
  ts: string;
  event: string;
  tool?: string;
  version?: number;
  ok?: boolean;
  approved?: boolean;
  new_tool?: boolean;
  gap_id?: string;
  decision?: string;
  scope?: string;
  reason?: string;
  error?: string;
  [key: string]: unknown;
};

export const DECISIONS = ["build", "extend", "compose", "skip"] as const;
export type Decision = (typeof DECISIONS)[number];

export type TimelineKind = "born" | "version" | "review_rejected" | "publish_failed" | "draft_rejected" | "deprecated";

export type Metrics = {
  events: number;
  firstTs: string | null;
  lastTs: string | null;
  /** Distinct tools: ever published, still active, deprecated. */
  tools: { published: number; active: number; deprecated: number };
  drafts: number;
  reviews: { total: number; rejected: number };
  /** `rejected` events: drafts closed without publishing (for example by a deprecation). */
  draftsRejected: number;
  librarianSweeps: number;
  calls: { total: number; ok: number; rate: number | null };
  /** Publish success counts publish events (every version), not unique tools. rate is null with no attempts. */
  publish: {
    attempts: number;
    published: number;
    failed: number;
    rate: number | null;
    /** One point per attempt, with the running totals after it. */
    series: { ts: string; tool: string; version: number | null; ok: boolean; published: number; failed: number; rate: number }[];
  };
  /** One point each time the active tool count changes. "reset" is a benchmark baseline wiping the registry. */
  toolCount: { ts: string; tool: string; change: "born" | "deprecated" | "reset"; active: number }[];
  /** Benchmark logs only: one point per finished task, in log order, with the running success rate. Empty otherwise. */
  tasks: { ts: string; task_id: string; index: number | null; pass: boolean; active: number; done: number; passed: number; rate: number; cost_usd: number | null }[];
  /** Per published version: failed publishes and rejecting reviews since the tool's previous publish.
   *  Tools with fix rounds but no publish yet are included with published: false. */
  fixRounds: { tool: string; version: number | null; ts: string; published: boolean; failedPublishes: number; rejectedReviews: number; rounds: number }[];
  /** Call counts per tool, most used first. */
  usage: { tool: string; calls: number; ok: number; failed: number; rate: number; deprecated: boolean }[];
  timeline: { ts: string; tool: string; version: number | null; kind: TimelineKind; detail?: string }[];
  /** Lanes for the timeline, in order of each tool's first event. */
  lanes: { tool: string; firstTs: string; bornTs: string | null; deprecatedTs: string | null }[];
  gaps: {
    total: number;
    byDecision: Record<Decision, number>;
    /** Gaps with a decision outside the four known ones. */
    other: number;
    /** Gaps whose draft (or a fix draft reusing it) was published as a brand-new tool. */
    ledToNewTool: number;
    withoutNewTool: number;
    withoutNewToolRate: number | null;
  };
};

/** Parses JSON Lines. Blank lines are ignored; lines that aren't a JSON object with string `ts` and `event` are skipped and counted. */
export function parseLog(text: string): { events: LogEvent[]; skipped: number } {
  const events: LogEvent[] = [];
  let skipped = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    try {
      const v: unknown = JSON.parse(line);
      if (v && typeof v === "object" && !Array.isArray(v) && typeof (v as LogEvent).event === "string" && typeof (v as LogEvent).ts === "string") {
        events.push(v as LogEvent);
      } else skipped++;
    } catch {
      skipped++;
    }
  }
  return { events, skipped };
}

const ver = (e: LogEvent) => (typeof e.version === "number" ? e.version : null);
const short = (s: unknown, n = 160) => {
  if (typeof s !== "string" || !s) return undefined;
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? one.slice(0, n - 1) + "…" : one;
};

export function computeMetrics(events: LogEvent[]): Metrics {
  const everPublished = new Set<string>();
  const active = new Set<string>();
  const deprecated = new Set<string>();
  const toolCount: Metrics["toolCount"] = [];
  const timeline: Metrics["timeline"] = [];
  const lanes = new Map<string, Metrics["lanes"][number]>();
  const lane = (tool: string, ts: string) => {
    let l = lanes.get(tool);
    if (!l) lanes.set(tool, (l = { tool, firstTs: ts, bornTs: null, deprecatedTs: null }));
    return l;
  };

  let drafts = 0, reviews = 0, reviewsRejected = 0, draftsRejected = 0, sweeps = 0;
  let calls = 0, okCalls = 0;
  let published = 0, failed = 0;
  const series: Metrics["publish"]["series"] = [];
  const pending = new Map<string, { failed: number; rejected: number; version: number | null; ts: string }>();
  const fixRounds: Metrics["fixRounds"] = [];
  const usage = new Map<string, { calls: number; ok: number }>();
  const gaps: LogEvent[] = [];
  const gapOfDraft = new Map<string, string>();
  const gapsWithNewTool = new Set<string>();
  const tasks: Metrics["tasks"] = [];

  const bump = (tool: string, e: LogEvent, key: "failed" | "rejected") => {
    const p = pending.get(tool) ?? { failed: 0, rejected: 0, version: null, ts: e.ts };
    p[key]++;
    p.version = ver(e);
    p.ts = e.ts;
    pending.set(tool, p);
  };

  for (const e of events) {
    const tool = typeof e.tool === "string" ? e.tool : undefined;
    switch (e.event) {
      case "gap_reported":
        gaps.push(e);
        break;
      case "draft_created":
        drafts++;
        if (tool) {
          lane(tool, e.ts);
          if (typeof e.gap_id === "string") gapOfDraft.set(`${tool}@${ver(e)}`, e.gap_id);
        }
        break;
      case "reviewed":
        reviews++;
        if (e.approved === false) {
          reviewsRejected++;
          if (tool) {
            lane(tool, e.ts);
            bump(tool, e, "rejected");
            timeline.push({ ts: e.ts, tool, version: ver(e), kind: "review_rejected", detail: short(e.notes) });
          }
        }
        break;
      case "publish_failed":
        failed++;
        series.push({ ts: e.ts, tool: tool ?? "?", version: ver(e), ok: false, published, failed, rate: published / (published + failed) });
        if (tool) {
          lane(tool, e.ts);
          bump(tool, e, "failed");
          const tests = typeof e.passed === "number" && typeof e.total === "number" ? `${e.passed}/${e.total} tests passed` : undefined;
          timeline.push({ ts: e.ts, tool, version: ver(e), kind: "publish_failed", detail: tests ?? short(e.error) });
        }
        break;
      case "published": {
        published++;
        series.push({ ts: e.ts, tool: tool ?? "?", version: ver(e), ok: true, published, failed, rate: published / (published + failed) });
        if (!tool) break;
        // Logs from before the librarian have no new_tool: the first publish of a tool is its birth.
        const isNew = typeof e.new_tool === "boolean" ? e.new_tool : !everPublished.has(tool);
        const l = lane(tool, e.ts);
        if (isNew && l.bornTs === null) l.bornTs = e.ts;
        if (isNew) {
          const g = gapOfDraft.get(`${tool}@${ver(e)}`);
          if (g !== undefined) gapsWithNewTool.add(g);
        }
        everPublished.add(tool);
        if (!active.has(tool)) {
          active.add(tool);
          // A log that starts mid-run can show a tool's v2 first: it still exists, so it counts.
          toolCount.push({ ts: e.ts, tool, change: "born", active: active.size });
        }
        timeline.push({ ts: e.ts, tool, version: ver(e), kind: isNew ? "born" : "version", detail: typeof e.tests === "number" ? `${e.tests} tests` : undefined });
        const p = pending.get(tool);
        fixRounds.push({
          tool, version: ver(e), ts: e.ts, published: true,
          failedPublishes: p?.failed ?? 0, rejectedReviews: p?.rejected ?? 0, rounds: (p?.failed ?? 0) + (p?.rejected ?? 0),
        });
        pending.delete(tool);
        break;
      }
      case "rejected":
        draftsRejected++;
        if (tool) {
          lane(tool, e.ts);
          timeline.push({ ts: e.ts, tool, version: ver(e), kind: "draft_rejected", detail: short(e.reason) });
        }
        break;
      case "deprecated":
        if (!tool) break;
        deprecated.add(tool);
        lane(tool, e.ts).deprecatedTs = e.ts;
        if (active.delete(tool)) toolCount.push({ ts: e.ts, tool, change: "deprecated", active: active.size });
        timeline.push({ ts: e.ts, tool, version: ver(e), kind: "deprecated", detail: short(e.reason) });
        break;
      case "bench_reset":
        if (active.size) {
          active.clear();
          toolCount.push({ ts: e.ts, tool: "", change: "reset", active: 0 });
        }
        break;
      case "bench_task_finished": {
        const pass = e.pass === true;
        const passed = (tasks.at(-1)?.passed ?? 0) + (pass ? 1 : 0);
        tasks.push({
          ts: e.ts, task_id: typeof e.task_id === "string" ? e.task_id : "?", index: typeof e.index === "number" ? e.index : null,
          pass, active: active.size, done: tasks.length + 1, passed, rate: passed / (tasks.length + 1),
          cost_usd: typeof e.cost_usd === "number" ? e.cost_usd : null,
        });
        break;
      }
      case "similarity_checked":
        if (e.scope === "all") sweeps++;
        break;
      case "call":
        calls++;
        if (e.ok === true) okCalls++;
        if (tool) {
          const u = usage.get(tool) ?? { calls: 0, ok: 0 };
          u.calls++;
          if (e.ok === true) u.ok++;
          usage.set(tool, u);
        }
        break;
      // tests_added, tests_removed and unknown events don't feed any metric.
    }
  }

  for (const [tool, p] of pending) {
    fixRounds.push({ tool, version: p.version, ts: p.ts, published: false, failedPublishes: p.failed, rejectedReviews: p.rejected, rounds: p.failed + p.rejected });
  }

  const byDecision = Object.fromEntries(DECISIONS.map((d) => [d, 0])) as Record<Decision, number>;
  let other = 0;
  for (const g of gaps) {
    if ((DECISIONS as readonly string[]).includes(g.decision as string)) byDecision[g.decision as Decision]++;
    else other++;
  }
  const ledToNewTool = gaps.filter((g) => typeof g.gap_id === "string" && gapsWithNewTool.has(g.gap_id)).length;
  const attempts = published + failed;

  return {
    events: events.length,
    firstTs: events[0]?.ts ?? null,
    lastTs: events.at(-1)?.ts ?? null,
    tools: { published: everPublished.size, active: active.size, deprecated: deprecated.size },
    drafts,
    reviews: { total: reviews, rejected: reviewsRejected },
    draftsRejected,
    librarianSweeps: sweeps,
    calls: { total: calls, ok: okCalls, rate: calls ? okCalls / calls : null },
    publish: { attempts, published, failed, rate: attempts ? published / attempts : null, series },
    toolCount,
    tasks,
    fixRounds,
    usage: [...usage]
      .map(([tool, u]) => ({ tool, calls: u.calls, ok: u.ok, failed: u.calls - u.ok, rate: u.ok / u.calls, deprecated: deprecated.has(tool) }))
      .sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool)),
    timeline,
    lanes: [...lanes.values()],
    gaps: {
      total: gaps.length,
      byDecision,
      other,
      ledToNewTool,
      withoutNewTool: gaps.length - ledToNewTool,
      withoutNewToolRate: gaps.length ? (gaps.length - ledToNewTool) / gaps.length : null,
    },
  };
}
