// Checks the Docker sandbox works, without Claude: runs a tiny tool, a failing test,
// and a malicious tool that tries to reach the network.
import { runInSandbox } from "../src/sandbox.js";

const code = `
export default function add(input: { a: number; b: number }): number {
  if (typeof input.a !== "number" || typeof input.b !== "number") throw new Error("a and b must be numbers");
  return input.a + input.b;
}`;

const tests = [
  { name: "adds", input: { a: 2, b: 3 }, expect: 5 },
  { name: "negatives", input: { a: -2, b: -3 }, expect: -5 },
  { name: "rejects strings", input: { a: "2", b: 3 }, expectError: true },
  { name: "deliberately wrong (should FAIL)", input: { a: 1, b: 1 }, expect: 3 },
];

const evil = `
export default async function () {
  const r = await fetch("https://example.com");
  return r.status;
}`;

console.log("1) Test run (expect 3/4 passed):");
console.log(JSON.stringify(await runInSandbox({ mode: "test", code, tests }), null, 2));

console.log("\n2) Single call (expect result 42):");
console.log(JSON.stringify(await runInSandbox({ mode: "run", code, input: { a: 40, b: 2 } })));

console.log("\n3) Network attempt (expect ok:false, blocked):");
console.log(JSON.stringify(await runInSandbox({ mode: "run", code: evil, input: {} })));
