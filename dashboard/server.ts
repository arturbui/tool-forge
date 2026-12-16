// The dashboard's HTTP server. It serves exactly two routes and nothing else:
//   GET /             the page (dashboard/index.html, a fixed file)
//   GET /api/metrics  the log, re-read on every request, run through src/metrics.ts
// Every other path or method is a 404. No part of the URL is ever used as a file path.
import http from "node:http";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { computeMetrics, parseLog, type Metrics } from "../src/metrics.js";

export type DashboardOptions = { logFile: string; sample: boolean };
export type MetricsResponse = {
  /** logFile is a display path (see displayPath), never the absolute path. */
  source: { logFile: string; sample: boolean; exists: boolean; skippedLines: number };
  generatedAt: string;
  metrics: Metrics;
};

const PAGE = fileURLToPath(new URL("./index.html", import.meta.url));
const PROJECT_ROOT = path.resolve(path.dirname(PAGE), "..");

/** The log path as shown on the page and in the terminal: relative to the project root (registry/log.jsonl),
 *  or only its last folder and file name when it lives elsewhere, so screenshots never show a user name. */
export function displayPath(logFile: string): string {
  const rel = path.relative(PROJECT_ROOT, path.resolve(logFile));
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel.split(path.sep).join("/");
  return "…/" + path.resolve(logFile).split(/[\\/]/).filter(Boolean).slice(-2).join("/");
}
const HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  // The page is self-contained: inline script and style, data only from its own origin.
  "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

export async function loadMetrics(opts: DashboardOptions): Promise<MetricsResponse> {
  let text = "";
  let exists = true;
  try {
    text = await readFile(opts.logFile, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    exists = false;
  }
  const { events, skipped } = parseLog(text);
  return {
    source: { logFile: displayPath(opts.logFile), sample: opts.sample, exists, skippedLines: skipped },
    generatedAt: new Date().toISOString(),
    metrics: computeMetrics(events),
  };
}

export function createDashboardServer(opts: DashboardOptions): http.Server {
  return http.createServer(async (req, res) => {
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, { ...HEADERS, "Content-Type": type });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    try {
      let pathname = "";
      try {
        pathname = new URL(req.url ?? "", "http://localhost").pathname;
      } catch {
        // Unparseable URL: falls through to 404.
      }
      const read = req.method === "GET" || req.method === "HEAD";
      if (read && pathname === "/") return send(200, "text/html; charset=utf-8", await readFile(PAGE, "utf8"));
      if (read && pathname === "/api/metrics") return send(200, "application/json; charset=utf-8", JSON.stringify(await loadMetrics(opts)));
      send(404, "text/plain; charset=utf-8", "Not found");
    } catch (err) {
      console.error("dashboard:", err);
      send(500, "text/plain; charset=utf-8", "Internal error (see the server's console)");
    }
  });
}
