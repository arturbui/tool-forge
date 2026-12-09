import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const IMAGE = process.env.FORGE_SANDBOX_IMAGE ?? "tool-forge-sandbox";
const MARKER = "__FORGE_RESULT__";
const MAX_OUTPUT = 1_000_000; // bytes of stdout we're willing to read

export interface TestCase {
  name: string;
  input: unknown;
  expect?: unknown;
  expectError?: boolean;
}

export type SandboxRequest =
  | { mode: "test"; code: string; tests: TestCase[] }
  | { mode: "run"; code: string; input: unknown };

export type SandboxResult = { ok: boolean; error?: string; [key: string]: unknown };

/**
 * Runs generated tool code in a locked-down, throwaway container:
 * no network, read-only filesystem, no Linux capabilities, capped memory/CPU/processes.
 */
export function runInSandbox(req: SandboxRequest, timeoutMs = 30_000): Promise<SandboxResult> {
  const name = `forge-${randomUUID().slice(0, 8)}`;
  const args = [
    "run", "--rm", "-i",
    "--name", name,
    "--network", "none",
    "--read-only",
    "--tmpfs", "/tmp:rw,size=16m",
    "--memory", "256m",
    "--cpus", "0.5",
    "--pids-limit", "64",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    IMAGE,
  ];

  return new Promise((resolve) => {
    let settled = false;
    const finish = (r: SandboxResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };

    const child = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";

    const timer = setTimeout(() => {
      spawn("docker", ["kill", name], { stdio: "ignore" }).on("error", () => {});
      finish({ ok: false, error: `Sandbox timed out after ${timeoutMs}ms` });
    }, timeoutMs);

    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < MAX_OUTPUT) stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString("utf8")).slice(-4000);
    });
    child.on("error", (err) =>
      finish({ ok: false, error: `Could not start Docker (is Docker Desktop running?): ${err.message}` }),
    );
    child.on("close", (code) => {
      const line = stdout.split("\n").find((l) => l.startsWith(MARKER));
      if (!line) {
        finish({ ok: false, error: `Sandbox exited (code ${code}) without a result. stderr: ${stderr.trim()}` });
        return;
      }
      try {
        finish(JSON.parse(line.slice(MARKER.length)) as SandboxResult);
      } catch {
        finish({ ok: false, error: "Sandbox returned output that isn't valid JSON (result too large?)" });
      }
    });

    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(req));
  });
}
