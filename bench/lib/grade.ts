// The benchmark grader. Pure: no I/O, no LLM. It reads only the agent's final "ANSWER: <json>" line and compares it
// with the task's expected value; nothing the agent says about its own success counts.

export type Check =
  | { type: "number"; tolerance?: number }
  | { type: "string"; ignore_case?: boolean }
  /** Deep equality: object keys in any order, arrays in order, numbers within tolerance. */
  | { type: "json"; tolerance?: number }
  /** An array whose elements may come in any order (elements compared by deep equality). */
  | { type: "set" };

export type Task = {
  id: string;
  prompt: string;
  /** Data files the task reads, relative to bench/data/ (copied to the workspace's data/ folder). */
  files: string[];
  /** Told to the agent: the shape of the ANSWER line. */
  answer_format: string;
  expected: unknown;
  check: Check;
  family: string;
  difficulty: "easy" | "medium" | "hard";
  /** The task author's guess, for analysis only: is a reusable tool worth building here? */
  build_worthy: boolean;
};

export type Grade = { pass: boolean; reason: string; answer: unknown; answerRaw: string | null };

/** The last line of the form `ANSWER: ...`, tolerating Markdown around it (backticks, bold, a list bullet). */
export function extractAnswer(text: string | null | undefined): string | null {
  if (!text) return null;
  let found: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:[-*>]\s*)?(?:\*\*|__)?ANSWER(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.*?)\s*$/.exec(raw);
    if (m) found = m[1];
  }
  if (found === null) return null;
  let v = found.replace(/(\*\*|__)\s*$/, "").trim();
  const fenced = /^`+([\s\S]*?)`+$/.exec(v);
  if (fenced) v = fenced[1].trim();
  return v;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

export function deepEqual(a: unknown, b: unknown, tol = 0): boolean {
  if (typeof a === "number" && typeof b === "number") return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol + 1e-9;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i], tol));
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k], tol));
  }
  return a === b;
}

const show = (x: unknown) => {
  const s = JSON.stringify(x) ?? String(x);
  return s.length > 120 ? s.slice(0, 119) + "…" : s;
};

/** Grades the agent's final message for one task. */
export function grade(task: Pick<Task, "expected" | "check">, finalText: string | null | undefined): Grade {
  const answerRaw = extractAnswer(finalText);
  if (answerRaw === null) return { pass: false, reason: "no ANSWER line", answer: null, answerRaw };
  let answer: unknown;
  let parsed = true;
  try {
    answer = JSON.parse(answerRaw);
  } catch {
    parsed = false;
    answer = answerRaw;
  }
  const c = task.check;
  const fail = (why: string): Grade => ({ pass: false, reason: why, answer, answerRaw });
  const okay: Grade = { pass: true, reason: "correct", answer, answerRaw };
  switch (c.type) {
    case "number": {
      // A number written as a JSON string ("42") is accepted; any other text is not.
      const n = typeof answer === "number" ? answer : typeof answer === "string" && /^\s*-?\d+(\.\d+)?([eE][-+]?\d+)?\s*$/.test(answer) ? Number(answer) : NaN;
      if (!Number.isFinite(n)) return fail(`not a number: ${show(answer)}`);
      return deepEqual(n, task.expected, c.tolerance ?? 0) ? okay : fail(`expected ${show(task.expected)}, got ${show(n)}`);
    }
    case "string": {
      // Unquoted text is accepted for string answers (ANSWER: Monday).
      if (typeof answer !== "string") return fail(`not a string: ${show(answer)}`);
      const norm = (s: string) => (c.ignore_case ? s.trim().toLowerCase() : s.trim());
      return norm(answer) === norm(String(task.expected)) ? okay : fail(`expected ${show(task.expected)}, got ${show(answer)}`);
    }
    case "json":
      if (!parsed) return fail(`not valid JSON: ${show(answerRaw)}`);
      return deepEqual(answer, task.expected, c.tolerance ?? 0) ? okay : fail(`expected ${show(task.expected)}, got ${show(answer)}`);
    case "set": {
      if (!parsed || !Array.isArray(answer) || !Array.isArray(task.expected)) return fail(`not a JSON array: ${show(answerRaw)}`);
      const rest = [...task.expected];
      for (const x of answer) {
        const i = rest.findIndex((y) => deepEqual(x, y));
        if (i < 0) return fail(`unexpected element ${show(x)}`);
        rest.splice(i, 1);
      }
      return rest.length ? fail(`missing ${show(rest)}`) : okay;
    }
  }
}

/** Problems with a task file (used by the e2e test and by the runner before it starts). Empty when valid. */
export function validateTasks(tasks: Task[], fileExists: (name: string) => boolean): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const t of tasks) {
    if (!/^[a-z0-9_-]{1,40}$/i.test(t.id ?? "")) problems.push(`bad id: ${show(t.id)}`);
    if (ids.has(t.id)) problems.push(`duplicate id: ${t.id}`);
    ids.add(t.id);
    if (!t.prompt || !t.answer_format) problems.push(`${t.id}: missing prompt or answer_format`);
    if (!["number", "string", "json", "set"].includes(t.check?.type)) problems.push(`${t.id}: unknown check`);
    for (const f of t.files ?? []) if (!/^[\w.-]+$/.test(f) || !fileExists(f)) problems.push(`${t.id}: missing data file ${f}`);
    // The expected value must pass its own check when given as the answer.
    const self = grade(t, `ANSWER: ${JSON.stringify(t.expected)}`);
    if (!self.pass) problems.push(`${t.id}: expected value fails its own check (${self.reason})`);
  }
  return problems;
}
