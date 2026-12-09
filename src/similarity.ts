// Cheap overlap detection between tools: names, descriptions and input schemas. No embeddings.
// Words that many tools share ("rows", "returns") carry little weight (IDF), so a registry
// full of row-processing tools doesn't flag every pair.

export interface ToolProfile {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface SimilarPair {
  a: string;
  b: string;
  score: number;
  reasons: string[];
}

export interface Composition {
  tool: string;
  covered_by: [string, string];
  reasons: string[];
}

const STOP = new Set(
  ("a an and are as at be by can each either for from in into is it its of on one or the this to with " +
    "default given optional return returns tool value values use used when which plus per every result " +
    "zero more less than only not no other same also like").split(" "),
);

const stem = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

export const words = (text: string) =>
  [...new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w)).map(stem))];

export const nameTokens = (name: string) =>
  [...new Set(name.split("_").filter((t) => t.length >= 2 && !STOP.has(t)).map(stem))];

export const inputFields = (schema: Record<string, unknown>) =>
  Object.keys((schema.properties as Record<string, unknown> | undefined) ?? {}).map((k) => stem(k.toLowerCase()));

// "slug" matches "slugify": one token is a prefix of the other and at least 4 chars long.
const tokenMatch = (x: string, y: string) =>
  x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x)));

interface Features { name: string[]; desc: string[]; fields: string[]; returns: string[] }

/** Words after "returns" in the description (e.g. "Returns { columns, rows }"), else the whole description. */
const returnWords = (description: string) => {
  const m = /\breturns?\b([\s\S]*)/i.exec(description);
  return words(m ? m[1] : description);
};

function features(t: ToolProfile): Features {
  return {
    name: nameTokens(t.name), desc: words(t.description), fields: inputFields(t.inputSchema), returns: returnWords(t.description),
  };
}

/** Inverse document frequency over the registry: a token in every tool weighs ~0. */
function idf(all: string[][]) {
  const df = new Map<string, number>();
  for (const set of all) for (const w of new Set(set)) df.set(w, (df.get(w) ?? 0) + 1);
  const n = all.length;
  return (w: string) => Math.log((n + 1) / (df.get(w) ?? 0.5));
}

/** Weighted Jaccard with fuzzy token matching. Returns the score and the shared tokens. */
function overlap(x: string[], y: string[], weight: (w: string) => number) {
  const shared: string[] = [];
  const used = new Set<string>();
  for (const a of x) {
    const b = y.find((c) => !used.has(c) && tokenMatch(a, c));
    if (b !== undefined) { used.add(b); shared.push(a); }
  }
  const w = (list: string[]) => list.reduce((s, t) => s + weight(t), 0);
  const union = w(x) + w(y.filter((t) => !used.has(t)));
  return { score: union > 0 ? w(shared) / union : 0, shared };
}

export function findSimilar(tools: ToolProfile[], opts: { name?: string; minScore?: number } = {}) {
  const minScore = opts.minScore ?? 0.25;
  const f = new Map(tools.map((t) => [t.name, features(t)]));
  const wName = idf([...f.values()].map((x) => x.name));
  const wDesc = idf([...f.values()].map((x) => x.desc));
  const wField = idf([...f.values()].map((x) => x.fields));
  const involves = (...names: string[]) => !opts.name || names.includes(opts.name);

  const pairs: SimilarPair[] = [];
  for (let i = 0; i < tools.length; i++) {
    for (let j = i + 1; j < tools.length; j++) {
      const [a, b] = [tools[i].name, tools[j].name];
      if (!involves(a, b)) continue;
      const fa = f.get(a)!, fb = f.get(b)!;
      const n = overlap(fa.name, fb.name, wName);
      const d = overlap(fa.desc, fb.desc, wDesc);
      const s = overlap(fa.fields, fb.fields, wField);
      // Same inputs alone only means "same kind of data" (every text tool takes { text }), not "same job":
      // the schema term counts only as far as names or descriptions also overlap.
      const gate = Math.min(1, 2 * Math.max(n.score, d.score));
      const score = 0.35 * n.score + 0.35 * d.score + 0.3 * s.score * gate;
      if (score < minScore) continue;
      const reasons: string[] = [];
      if (n.shared.length) reasons.push(`names share ${n.shared.join(", ")}`);
      if (d.shared.length) reasons.push(`descriptions share ${d.shared.slice(0, 8).join(", ")}`);
      if (s.shared.length) reasons.push(`inputs share ${s.shared.join(", ")}`);
      pairs.push({ a, b, score: Math.round(score * 100) / 100, reasons });
    }
  }
  pairs.sort((x, y) => y.score - x.score);

  // Composition: T's name is covered by A + B, A shares T's inputs, and A's description
  // mentions an input field of B (A's output feeds B). Example: csv_to_markdown_table
  // ≈ parse_csv (csv → rows) then rows_to_markdown_table (rows → markdown).
  const compositions: Composition[] = [];
  for (const t of tools) {
    const ft = f.get(t.name)!;
    if (ft.name.length < 2) continue;
    for (const a of tools) {
      for (const b of tools) {
        if (new Set([t.name, a.name, b.name]).size < 3 || !involves(t.name, a.name, b.name)) continue;
        const fa = f.get(a.name)!, fb = f.get(b.name)!;
        const fromA = ft.name.filter((x) => fa.name.some((y) => tokenMatch(x, y)));
        const fromB = ft.name.filter((x) => fb.name.some((y) => tokenMatch(x, y)));
        const covered = ft.name.every((x) => fromA.includes(x) || fromB.includes(x));
        if (!covered || !fromA.length || !fromB.length || fromB.every((x) => fromA.includes(x))) continue;
        const sharedInputs = ft.fields.filter((x) => fa.fields.includes(x));
        const link = fb.fields.filter((x) => fa.returns.includes(x) && !sharedInputs.includes(x));
        if (!sharedInputs.length || !link.length) continue;
        compositions.push({
          tool: t.name,
          covered_by: [a.name, b.name],
          reasons: [
            `name parts ${fromA.join(", ")} come from ${a.name} and ${fromB.filter((x) => !fromA.includes(x)).join(", ")} from ${b.name}`,
            `${a.name} takes the same inputs (${sharedInputs.join(", ")})`,
            `${a.name} returns ${link.join(", ")}, which ${b.name} takes as input`,
          ],
        });
      }
    }
  }
  return { pairs, compositions };
}
