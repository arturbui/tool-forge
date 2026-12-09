// Runs inside the Docker sandbox. Reads one JSON request on stdin:
//   { mode: "test", code, tests }  or  { mode: "run", code, input }
// Writes one line to stdout: __FORGE_RESULT__{...json...}
import { writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

const MARKER = "__FORGE_RESULT__";
const CALL_TIMEOUT_MS = 5000;

// Anything the tool prints must not corrupt our result line.
console.log = (...args) => console.error(...args);
console.info = (...args) => console.error(...args);

function done(payload) {
  process.stdout.write(MARKER + JSON.stringify(payload) + "\n");
  process.exit(0);
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)),
  ]);
}

const errMsg = (e) => (e && e.message ? e.message : String(e));

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const req = JSON.parse(Buffer.concat(chunks).toString("utf8"));

let fn;
try {
  // Node 24 strips TypeScript types natively (erasable syntax only).
  await writeFile("/tmp/tool.ts", req.code, "utf8");
  const mod = await import("/tmp/tool.ts");
  fn = mod.default;
  if (typeof fn !== "function") throw new Error("Tool must `export default` a function.");
} catch (e) {
  done({ ok: false, error: `Failed to load tool: ${errMsg(e)}` });
}

if (req.mode === "run") {
  try {
    const result = await withTimeout(Promise.resolve(fn(req.input)), CALL_TIMEOUT_MS);
    done({ ok: true, result: result === undefined ? null : result });
  } catch (e) {
    done({ ok: false, error: errMsg(e) });
  }
}

// mode === "test"
const results = [];
for (const t of req.tests) {
  try {
    const actual = await withTimeout(Promise.resolve(fn(t.input)), CALL_TIMEOUT_MS);
    if (t.expectError) {
      results.push({ name: t.name, pass: false, reason: "expected an error, got a result", actual });
    } else {
      const pass = isDeepStrictEqual(actual, t.expect);
      results.push(pass ? { name: t.name, pass } : { name: t.name, pass, expected: t.expect, actual });
    }
  } catch (e) {
    results.push(
      t.expectError
        ? { name: t.name, pass: true }
        : { name: t.name, pass: false, reason: `threw: ${errMsg(e)}` },
    );
  }
}
done({ ok: true, passed: results.filter((r) => r.pass).length, total: results.length, results });
