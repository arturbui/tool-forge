// Generates bench/data/* and bench/tasks.jsonl. Deterministic: a seeded PRNG makes the data, and the expected
// answers are computed here by plain reference implementations, never written by hand.
// Run with: npm run bench:tasks   (the output is committed, so this only needs rerunning after editing it)
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Task, Check } from "./lib/grade.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(HERE, "data");
mkdirSync(DATA, { recursive: true });

// ---------- seeded PRNG (mulberry32) ----------
let seed = 20261218;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
const r2 = (x: number) => Math.round(x * 100) / 100;
const r1 = (x: number) => Math.round(x * 10) / 10;
const day = (iso: string) => Date.parse(iso + "T00:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const DAY = 86_400_000;
const written = new Set<string>();
const write = (name: string, text: string) => {
  written.add(name);
  writeFileSync(path.join(DATA, name), text.endsWith("\n") ? text : text + "\n", "utf8");
};
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sortedEntries = <V>(o: Record<string, V>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

// ---------- sales.csv ----------
const PRICES: Record<string, number> = { Widget: 9.5, Gadget: 24, Gizmo: 15.25, Doohickey: 4.75, Thingamajig: 39.99 };
const REGIONS = ["North", "South", "East", "West"] as const;
type Sale = { date: string; region: string; product: string; units: number; unit_price: number };
const sales: Sale[] = [];
{
  let d = day("2026-01-03");
  for (let i = 0; i < 60; i++) {
    d += int(1, 5) * DAY;
    const product = pick(Object.keys(PRICES));
    const discounted = rand() < 0.15;
    sales.push({ date: iso(d), region: pick(REGIONS), product, units: int(1, 30), unit_price: discounted ? r2(PRICES[product] * 0.9) : PRICES[product] });
  }
}
write("sales.csv", ["date,region,product,units,unit_price", ...sales.map((s) => `${s.date},${s.region},${s.product},${s.units},${s.unit_price.toFixed(2)}`)].join("\n"));
const cents = (s: Sale) => s.units * Math.round(s.unit_price * 100);
const sumRevenue = (rows: Sale[]) => rows.reduce((a, s) => a + cents(s), 0) / 100;
const groupBy = <T>(rows: T[], key: (r: T) => string) => {
  const m: Record<string, T[]> = {};
  for (const r of rows) (m[key(r)] ??= []).push(r);
  return m;
};

// ---------- employees.csv ----------
const FIRST = ["Aiste", "Bruno", "Chiara", "Dovydas", "Elif", "Farid", "Greta", "Hugo", "Ines", "Jonas", "Kaito", "Lina", "Mateo", "Nora", "Oskar", "Priya", "Quentin", "Rasa", "Sven", "Tomas", "Ugne", "Viktor", "Wanda", "Ximena", "Yusuf"];
const LAST = ["Adler", "Berg", "Costa", "Dahl", "Eriksen", "Fontaine", "Garcia", "Holm", "Ivanova", "Jansen", "Kowalski", "Lind", "Moreau", "Novak", "Olsen", "Petrov", "Quinn", "Rossi", "Sato", "Turner", "Urban", "Vidal", "Weber", "Xu", "Young"];
const DEPTS = ["Engineering", "Sales", "Support", "Finance"] as const;
type Emp = { id: number; name: string; department: string; hire_date: string; salary: number; manager_id: number | null };
const emps: Emp[] = [];
for (let i = 0; i < 25; i++) {
  const id = i + 1;
  const department = id === 1 ? "Finance" : id <= 5 ? DEPTS[id - 2] : pick(DEPTS);
  // 1 is the CEO; 2-5 head a department and report to 1; others report to their head or to an earlier member of their department.
  let manager_id: number | null = null;
  if (id >= 2 && id <= 5) manager_id = 1;
  if (id > 5) {
    const sameDept = emps.filter((e) => e.department === department && e.id >= 2);
    manager_id = pick(sameDept).id;
  }
  const base = { Engineering: 85000, Sales: 62000, Support: 48000, Finance: 70000 }[department]!;
  emps.push({
    id, name: `${FIRST[i]} ${LAST[(i * 7) % 25]}`, department,
    hire_date: iso(day("2012-01-01") + int(0, 14 * 365) * DAY),
    salary: (id === 1 ? 160000 : id <= 5 ? base + 30000 : base + int(-12, 25) * 1000),
    manager_id,
  });
}
write("employees.csv", ["id,name,department,hire_date,salary,manager_id", ...emps.map((e) => `${e.id},${e.name},${e.department},${e.hire_date},${e.salary},${e.manager_id ?? ""}`)].join("\n"));

// ---------- server.log ----------
type Line = { ts: string; level: string; service: string; user: string; ip: string; msg: string };
const LEVELS = ["INFO", "INFO", "INFO", "INFO", "DEBUG", "DEBUG", "WARN", "ERROR"];
const MSGS: Record<string, string[]> = {
  INFO: ["request served", "login ok", "cache refreshed", "job finished"],
  DEBUG: ["cache lookup", "query plan chosen", "retry scheduled"],
  WARN: ["slow response", "token near expiry", "disk at 80%"],
  ERROR: ["upstream timeout", "payment declined by gateway", "null field in payload", "database connection reset"],
};
const IPS = Array.from({ length: 12 }, (_, i) => `10.0.${i % 3}.${10 + i * 7}`);
const logLines: Line[] = [];
{
  let t = Date.parse("2026-03-14T08:00:00Z");
  for (let i = 0; i < 120; i++) {
    t += int(20, 220) * 1000;
    const level = pick(LEVELS);
    logLines.push({ ts: new Date(t).toISOString().replace(".000", ""), level, service: pick(["auth", "api", "billing", "worker"]), user: pick(["alice", "bob", "carol", "dave", "erin"]), ip: pick(IPS), msg: pick(MSGS[level]) });
  }
}
write("server.log", logLines.map((l) => `${l.ts} ${l.level} [${l.service}] user=${l.user} ip=${l.ip} msg="${l.msg}"`).join("\n"));
const errors = logLines.filter((l) => l.level === "ERROR");

// ---------- temps.csv ----------
const CITIES = ["Vilnius", "Riga", "Tallinn", "Warsaw"];
type Temp = { city: string; date: string; temp_c: number };
const temps: Temp[] = [];
for (const city of CITIES) for (let i = 0; i < 14; i++) temps.push({ city, date: iso(day("2026-01-01") + i * DAY), temp_c: r1(-15 + rand() * 20) });
write("temps.csv", ["city,date,temp_c", ...temps.map((t) => `${t.city},${t.date},${t.temp_c.toFixed(1)}`)].join("\n"));
const tempsOf = (city: string) => temps.filter((t) => t.city === city);

// ---------- inventory.json ----------
const TAGS = ["outdoor", "kitchen", "garden", "tools", "electronics"];
const ITEM_NAMES = ["Camping stove", "Chef knife", "Hose reel", "Cordless drill", "Head torch", "Cast iron pan", "Pruning shears", "Socket set", "Solar lantern", "Kettle", "Rake", "Multimeter", "Tent pegs", "Blender", "Seed tray", "Hammer", "Power bank", "Cutting board", "Wheelbarrow", "Tape measure"];
const inventory = ITEM_NAMES.map((name, i) => {
  const tags = [...new Set([pick(TAGS), ...(rand() < 0.5 ? [pick(TAGS)] : [])])].sort();
  return { sku: `SKU-${String(i + 1).padStart(3, "0")}`, name, qty: int(0, 40), price: r2(2 + rand() * 150), tags };
});
write("inventory.json", JSON.stringify(inventory, null, 2));

// ---------- transactions.csv + rates.json ----------
const RATES: Record<string, number> = { EUR: 1, USD: 1.08, GBP: 0.85 };
write("rates.json", JSON.stringify({ base: "EUR", note: "1 EUR equals this many units of each currency", rates: RATES }, null, 2));
const txs = Array.from({ length: 24 }, (_, i) => ({ id: `T${String(i + 1).padStart(3, "0")}`, account: pick(["ACC-1", "ACC-2", "ACC-3"]), amount: r2(5 + rand() * 495), currency: pick(Object.keys(RATES)), date: iso(day("2026-05-01") + int(0, 29) * DAY) }));
write("transactions.csv", ["id,account,amount,currency,date", ...txs.map((t) => `${t.id},${t.account},${t.amount.toFixed(2)},${t.currency},${t.date}`)].join("\n"));
const toEur = (t: { amount: number; currency: string }) => t.amount / RATES[t.currency];

// ---------- config.json, article.txt ----------
write("config.json", JSON.stringify({ service: "forge-demo", max_retries: 5, timeout_ms: 2500, features: { beta: true, audit: false } }, null, 2));
const ARTICLE = `The river town woke early on market days. Before the sun cleared the hills the bakers had lit their ovens and the fishermen were already hauling crates up from the river. Market days were loud and long, and nobody in the town complained about that.

The market square filled with stalls by seven. Farmers brought apples and cabbages, weavers brought blankets, and an old clockmaker brought the same three clocks he had brought for twenty years. Nobody ever bought his clocks. He said the clocks were not for sale anyway, they were there to keep the market honest about the time.

Children ran between the stalls with bread in their hands. The bakers pretended not to notice when a loaf went missing, because the children always came back later with coins from their parents. The town had its own rules, and most of them were never written down.

By noon the square was crowded and the river was bright. Traders from the coast arrived with salt and dried fish, and the farmers argued with them about prices until both sides were satisfied. Then the bells rang, the clockmaker checked his clocks, and the market slowly emptied.

In the evening the town was quiet again. The stalls were folded, the square was swept, and the river carried the last light of the day toward the sea. On market days the town was tired, and the town was happy.`;
write("article.txt", ARTICLE);
const words = ARTICLE.toLowerCase().match(/[a-z]+/g)!;
const freq: Record<string, number> = {};
for (const w of words) freq[w] = (freq[w] ?? 0) + 1;
const byFreq = Object.entries(freq).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));

// ---------- reference helpers ----------
const luhn = (s: string) => {
  const d = s.replace(/\s/g, "");
  if (!/^\d+$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = +d[d.length - 1 - i];
    if (i % 2) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
};
const luhnComplete = (prefix: string) => { for (let c = 0; c < 10; c++) if (luhn(prefix + c)) return prefix + c; throw new Error("unreachable"); };
const IBAN_LEN: Record<string, number> = { LT: 20, DE: 22, GB: 22 };
const ibanMod = (s: string) => {
  const r = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let m = 0;
  for (const ch of r) m = (m * 10 + +ch) % 97;
  return m;
};
const ibanValid = (raw: string) => { const s = raw.replace(/\s/g, "").toUpperCase(); return IBAN_LEN[s.slice(0, 2)] === s.length && /^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(s) && ibanMod(s) === 1; };
const makeIban = (cc: string, bban: string) => { const check = 98 - ibanMod(cc + "00" + bban); return cc + String(check).padStart(2, "0") + bban; };
const digits = (n: number) => Array.from({ length: n }, () => int(0, 9)).join("");
const ROMAN: [number, string][] = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
const toRoman = (n: number) => { let s = ""; for (const [v, r] of ROMAN) while (n >= v) { s += r; n -= v; } return s; };
const fromRoman = (s: string) => { let n = 0, i = 0; for (const [v, r] of ROMAN) while (s.startsWith(r, i)) { n += v; i += r.length; } return n; };
const caesar = (s: string, k: number) => s.replace(/[a-z]/gi, (c) => { const b = c <= "Z" ? 65 : 97; return String.fromCharCode(((c.charCodeAt(0) - b + k + 26) % 26) + b); });
const isoWeek = (d: string) => {
  const t = new Date(day(d));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7) + 3); // the Thursday of the same ISO week decides the year
  return 1 + Math.floor((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / DAY / 7);
};
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ageOn = (birth: string, on: string) => { const [by, bm, bd] = birth.split("-").map(Number), [y, m, d] = on.split("-").map(Number); return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0); };
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
const fib = (n: number) => { let a = 0n, b = 1n; for (let i = 0; i < n; i++) [a, b] = [b, a + b]; return a.toString(); };
const slug = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

// ---------- tasks ----------
const N = (tol = 0): Check => ({ type: "number", tolerance: tol });
const J = (tol = 0): Check => ({ type: "json", tolerance: tol });
const S = (ignoreCase = false): Check => ({ type: "string", ignore_case: ignoreCase });
const SET: Check = { type: "set" };
type Def = Omit<Task, "id">;
const defs: Def[] = [];
const add = (family: string, difficulty: Task["difficulty"], build_worthy: boolean, prompt: string, files: string[], answer_format: string, expected: unknown, check: Check) =>
  defs.push({ family, difficulty, build_worthy, prompt, files, answer_format, expected, check });

const SLUG_RULE = "A slug is: Unicode letters with their accents removed, lowercased, every run of characters that aren't a-z or 0-9 replaced by a single hyphen, and no leading or trailing hyphens.";
const WORD_RULE = "Lowercase the text; a word is a maximal run of the letters a-z.";
const R2 = "Round only the final values to 2 decimals.";

// 1
add("sales", "easy", true, "What is the total revenue (units × unit_price, summed over all rows) in data/sales.csv?", ["sales.csv"], "a JSON number, rounded to 2 decimals", sumRevenue(sales), N(0.006));
const titles1 = ["Hello World!", "Ąžuolas & Beržas: 2026", "  Spaces   everywhere  ", "C'est déjà l'été", "100% Pure -- Orange Juice"];
add("text", "easy", true, `Make URL slugs for these titles: ${JSON.stringify(titles1)}. ${SLUG_RULE}`, [], "a JSON array of strings, in the same order as the titles", titles1.map(slug), J());
const revByRegion = Object.entries(groupBy(sales, (s) => s.region)).map(([r, rows]) => [r, sumRevenue(rows)] as [string, number]).sort((a, b) => b[1] - a[1]);
add("sales", "medium", true, "What's the total revenue (units × unit_price) per region in data/sales.csv? Sort from highest to lowest.", ["sales.csv"], 'a JSON array of [region, revenue] pairs, highest revenue first, revenue rounded to 2 decimals, e.g. [["North", 123.45], ...]', revByRegion, J(0.006));
add("dates", "easy", true, "How many days are there from 2026-01-15 to 2026-12-25 (the difference between the two dates, so consecutive days are 1 day apart)?", [], "a JSON number", (day("2026-12-25") - day("2026-01-15")) / DAY, N());
// 5
add("trivial", "easy", false, "What is the value of max_retries in data/config.json?", ["config.json"], "a JSON number", 5, N());
const unitsByProduct = Object.entries(groupBy(sales, (s) => s.product)).map(([p, rows]) => [p, rows.reduce((a, s) => a + s.units, 0)] as [string, number]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
add("sales", "medium", true, "Which products sold the most units overall in data/sales.csv? Give the top 3 (ties broken alphabetically).", ["sales.csv"], "a JSON array of 3 product names, most units first", unitsByProduct.slice(0, 3).map((x) => x[0]), J());
add("text", "easy", true, "How many words are in data/article.txt, where a word is any maximal run of non-whitespace characters?", ["article.txt"], "a JSON number", ARTICLE.split(/\s+/).filter(Boolean).length, N());
const primes = Array.from({ length: 51 }, (_, i) => 100 + i).filter((n) => { for (let d = 2; d * d <= n; d++) if (n % d === 0) return false; return true; });
add("numbers", "easy", true, "List all prime numbers between 100 and 150 inclusive.", [], "a JSON array of numbers, ascending", primes, J());
add("logs", "easy", true, "How many lines in data/server.log have the level ERROR? (The level is the second space-separated field.)", ["server.log"], "a JSON number", errors.length, N());
// 10
const avgPrice = sortedEntries(Object.fromEntries(Object.entries(groupBy(sales, (s) => s.product)).map(([p, rows]) => [p, r2(rows.reduce((a, s) => a + s.unit_price, 0) / rows.length)])));
add("sales", "medium", true, "What's the average unit_price per product in data/sales.csv (the plain mean over that product's rows), rounded to 2 decimals?", ["sales.csv"], 'a JSON object mapping product name to average price, e.g. {"Widget": 9.5}', avgPrice, J(0.006));
add("dates", "easy", true, "What day of the week is 2027-03-01?", [], 'a JSON string with the English weekday name, e.g. "Friday"', WEEKDAYS[new Date(day("2027-03-01")).getUTCDay()], S(true));
const cardsValid = [luhnComplete("453957876362148"), luhnComplete("601100099990139"), luhnComplete("37828224631000")];
const cards = [cardsValid[0], "4539578763621487", cardsValid[1].replace(/(\d{4})(?=\d)/g, "$1 "), "1234567812345678", cardsValid[2], "79927398713"];
add("validation", "medium", true, `Which of these numbers pass the Luhn checksum? Spaces are ignored. ${JSON.stringify(cards)}`, [], "a JSON array of the numbers that pass, exactly as written in the list, in list order", cards.filter(luhn), J());
const avgSalary = sortedEntries(Object.fromEntries(Object.entries(groupBy(emps, (e) => e.department)).map(([d, rows]) => [d, Math.round(rows.reduce((a, e) => a + e.salary, 0) / rows.length)])));
add("employees", "medium", true, "What is the average salary per department in data/employees.csv, rounded to the nearest whole number?", ["employees.csv"], 'a JSON object mapping department to average salary, e.g. {"Sales": 61000}', avgSalary, J(0.5));
add("text", "medium", true, `What are the 5 most frequent words in data/article.txt? ${WORD_RULE} Ties are broken alphabetically.`, ["article.txt"], "a JSON array of 5 words, most frequent first", byFreq.slice(0, 5).map((x) => x[0]), J());
// 15
const perLevel = sortedEntries(Object.fromEntries(Object.entries(groupBy(logLines, (l) => l.level)).map(([k, v]) => [k, v.length])));
add("logs", "easy", true, "How many lines of each level are there in data/server.log? (The level is the second space-separated field.)", ["server.log"], 'a JSON object mapping level to line count, e.g. {"INFO": 3, "WARN": 1}', perLevel, J());
add("trivial", "easy", false, "Reverse the string 'stressed'.", [], "a JSON string", "desserts", S());
add("numbers", "easy", true, "Write 1994 in Roman numerals.", [], "a JSON string", toRoman(1994), S(true));
const revByMonth = Object.entries(groupBy(sales, (s) => s.date.slice(0, 7))).map(([m, rows]) => [m, sumRevenue(rows)] as [string, number]).sort((a, b) => a[0].localeCompare(b[0]));
add("sales", "medium", true, "What's the total revenue (units × unit_price) per month in data/sales.csv?", ["sales.csv"], 'a JSON array of ["YYYY-MM", revenue] pairs sorted by month, revenue rounded to 2 decimals', revByMonth, J(0.006));
let weekdaysDec = 0;
for (let t = day("2026-12-01"); t <= day("2026-12-31"); t += DAY) if (![0, 6].includes(new Date(t).getUTCDay())) weekdaysDec++;
add("dates", "medium", true, "How many weekdays (Monday to Friday) are there from 2026-12-01 to 2026-12-31, both included? Ignore public holidays.", [], "a JSON number", weekdaysDec, N());
// 20
add("employees", "easy", true, "Which employees in the Engineering department of data/employees.csv earn more than 90000?", ["employees.csv"], "a JSON array of their names, sorted alphabetically", emps.filter((e) => e.department === "Engineering" && e.salary > 90000).map((e) => e.name).sort(), J());
add("inventory", "easy", true, "What is the total stock value (qty × price, summed over all items) in data/inventory.json?", ["inventory.json"], "a JSON number, rounded to 2 decimals", r2(inventory.reduce((a, i) => a + i.qty * i.price, 0)), N(0.006));
const pals = ["A man, a plan, a canal: Panama", "Never odd or even", "tool-forge", "Was it a car or a cat I saw?", "Ąžuolas", "No lemon, no melon"];
const isPal = (s: string) => { const t = s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""); return t === [...t].reverse().join(""); };
add("text", "easy", true, `For each of these strings, is it a palindrome when case, spaces and punctuation are ignored? ${JSON.stringify(pals)}`, [], "a JSON array of booleans, in list order", pals.map(isPal), J());
add("logs", "easy", true, "How many distinct IP addresses (the ip=... field) appear in data/server.log?", ["server.log"], "a JSON number", new Set(logLines.map((l) => l.ip)).size, N());
const romans = ["XLII", "MMXXVI", "CDXLIV", "MCMLXXXIV"];
add("numbers", "easy", true, `Convert these Roman numerals to numbers: ${JSON.stringify(romans)}.`, [], "a JSON array of numbers, in list order", romans.map(fromRoman), J());
// 25
add("sales", "medium", true, "What is the median of the units column for the West region in data/sales.csv? With an even number of rows, the median is the mean of the two middle values.", ["sales.csv"], "a JSON number", median(sales.filter((s) => s.region === "West").map((s) => s.units)), N(0.001));
const avgTemp = sortedEntries(Object.fromEntries(CITIES.map((c) => [c, r1(tempsOf(c).reduce((a, t) => a + t.temp_c, 0) / 14)])));
add("temps", "easy", true, "What is the average temperature per city in data/temps.csv, rounded to 1 decimal?", ["temps.csv"], 'a JSON object mapping city to average °C, e.g. {"Oslo": -3.2}', avgTemp, J(0.051));
const ibans = [makeIban("LT", digits(16)), makeIban("DE", digits(18)), makeIban("GB", "WEST" + digits(14)), makeIban("LT", digits(16)), makeIban("DE", digits(18))];
ibans[3] = ibans[3].slice(0, 10) + ((+ibans[3][10] + 1) % 10) + ibans[3].slice(11); // one wrong digit
ibans[4] = ibans[4].slice(0, -1); // too short
ibans[1] = ibans[1].replace(/(.{4})(?=.)/g, "$1 "); // grouped with spaces, still valid
add("validation", "medium", true, `Which of these IBANs are valid? An IBAN is valid if, with spaces removed, its length matches its country (LT 20, DE 22, GB 22) and the ISO 13616 mod-97 check gives 1. ${JSON.stringify(ibans)}`, [], "a JSON array of booleans, in list order", ibans.map(ibanValid), J());
add("inventory", "medium", true, 'Which items in data/inventory.json have the tag "outdoor" and fewer than 10 in stock (qty < 10)?', ["inventory.json"], "a JSON array of their sku values, sorted", inventory.filter((i) => i.tags.includes("outdoor") && i.qty < 10).map((i) => i.sku).sort(), J());
add("dates", "easy", true, "What date is 45 days after 2026-11-20?", [], 'a JSON string "YYYY-MM-DD"', iso(day("2026-11-20") + 45 * DAY), S());
// 30
add("trivial", "easy", false, "How many files are in the data/ folder (files only, not counting folders)?", [], "a JSON number", written.size, N());
const titles2 = ["Šiaulių Bankas — 2027 Q1", "Ready? Set... Go!", "Über-cool Ideas", "  --Already-Slugged--  "];
add("text", "easy", true, `Make URL slugs for these titles: ${JSON.stringify(titles2)}. ${SLUG_RULE}`, [], "a JSON array of strings, in the same order as the titles", titles2.map(slug), J());
add("sales", "easy", true, "How many rows in data/sales.csv have 20 or more units?", ["sales.csv"], "a JSON number", sales.filter((s) => s.units >= 20).length, N());
const nums = [84, 126, 210];
const g = nums.reduce(gcd), l = nums.reduce((a, b) => (a * b) / gcd(a, b));
add("numbers", "easy", true, `What are the greatest common divisor and the least common multiple of ${JSON.stringify(nums)}?`, [], 'a JSON object {"gcd": number, "lcm": number}', { gcd: g, lcm: l }, J());
const warmest = sortedEntries(Object.fromEntries(CITIES.map((c) => [c, tempsOf(c).reduce((best, t) => (t.temp_c > best.temp_c ? t : best)).date])));
add("temps", "medium", true, "For each city in data/temps.csv, on which date was it warmest? If several dates tie, take the earliest.", ["temps.csv"], 'a JSON object mapping city to "YYYY-MM-DD"', warmest, J());
// 35
const errPerHour = sortedEntries(Object.fromEntries(Object.entries(groupBy(errors, (l) => l.ts.slice(11, 13))).map(([h, v]) => [h, v.length])));
add("logs", "medium", true, 'How many ERROR lines are there per hour in data/server.log? Use the two-digit UTC hour of the timestamp, and include only hours with at least one ERROR.', ["server.log"], 'a JSON object mapping hour to count, e.g. {"08": 2}', errPerHour, J());
const deptTotals = Object.entries(groupBy(emps, (e) => e.department)).map(([d, rows]) => [d, rows.reduce((a, e) => a + e.salary, 0)] as [string, number]).sort((a, b) => b[1] - a[1]);
add("employees", "easy", true, "Which department in data/employees.csv has the highest total salary?", ["employees.csv"], "a JSON string with the department name", deptTotals[0][0], S(true));
const births = ["1990-12-18", "1990-12-19", "2000-02-29", "1985-06-30", "2008-12-31"];
add("dates", "medium", true, `How old (in full years) is a person on 2026-12-18 for each of these birth dates? ${JSON.stringify(births)}`, [], "a JSON array of numbers, in list order", births.map((b) => ageOn(b, "2026-12-18")), J());
const eurPerAcc = sortedEntries(Object.fromEntries(Object.entries(groupBy(txs, (t) => t.account)).map(([a, rows]) => [a, r2(rows.reduce((s, t) => s + toEur(t), 0))])));
add("currency", "hard", true, `Convert every transaction in data/transactions.csv to EUR using data/rates.json and give the total per account. ${R2}`, ["transactions.csv", "rates.json"], 'a JSON object mapping account to EUR total, e.g. {"ACC-9": 10.5}', eurPerAcc, J(0.011));
const vt = tempsOf("Vilnius").map((t) => t.temp_c), vm = vt.reduce((a, b) => a + b, 0) / vt.length;
add("temps", "medium", true, "What is the population standard deviation of the Vilnius temperatures in data/temps.csv, rounded to 2 decimals?", ["temps.csv"], "a JSON number", r2(Math.sqrt(vt.reduce((a, x) => a + (x - vm) ** 2, 0) / vt.length)), N(0.006));
// 40
add("text", "easy", true, 'Encode "Attack at dawn!" with a Caesar cipher, shift 3: letters move 3 places forward in the alphabet, wrapping around, case is kept, everything else is unchanged.', [], "a JSON string", caesar("Attack at dawn!", 3), S());
const gadgetRegions = Object.entries(groupBy(sales.filter((s) => s.product === "Gadget"), (s) => s.region)).map(([r, rows]) => [r, sumRevenue(rows)] as [string, number]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
add("sales", "medium", true, "Which 2 regions had the highest Gadget revenue (units × unit_price) in data/sales.csv?", ["sales.csv"], "a JSON array of 2 region names, highest first", gadgetRegions.slice(0, 2).map((x) => x[0]), J());
add("numbers", "easy", true, "Write 2026 in binary, hexadecimal and base 36 (digits 0-9 then a-z, lowercase).", [], 'a JSON object {"binary": string, "hex": string, "base36": string}', { binary: (2026).toString(2), hex: (2026).toString(16), base36: (2026).toString(36) }, J());
add("trivial", "easy", false, "What is 6 × 7?", [], "a JSON number", 42, N());
const perTag: Record<string, number> = {};
for (const i of inventory) for (const t of i.tags) perTag[t] = (perTag[t] ?? 0) + 1;
add("inventory", "easy", true, "How many items in data/inventory.json carry each tag? (An item with two tags counts once for each.)", ["inventory.json"], 'a JSON object mapping tag to item count', sortedEntries(perTag), J());
// 45
add("dates", "medium", true, "What are the ISO 8601 week numbers of 2026-12-31 and 2027-01-01?", [], "a JSON array of 2 numbers", [isoWeek("2026-12-31"), isoWeek("2027-01-01")], J());
const errByUser = Object.entries(groupBy(errors, (l) => l.user)).map(([u, v]) => [u, v.length] as [string, number]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
add("logs", "medium", true, "Which user (the user=... field) has the most ERROR lines in data/server.log? Ties are broken alphabetically.", ["server.log"], "a JSON string with the user name", errByUser[0][0], S());
const long = byFreq.filter(([w]) => w.length >= 6);
add("text", "medium", true, `Which word with at least 6 letters occurs most often in data/article.txt? ${WORD_RULE} Ties are broken alphabetically.`, ["article.txt"], "a JSON string", long[0][0], S(true));
add("sales", "medium", true, "What percentage of the total revenue (units × unit_price) in data/sales.csv comes from the product Widget? Round to 1 decimal.", ["sales.csv"], "a JSON number (a percentage, e.g. 12.3)", r1((100 * sumRevenue(sales.filter((s) => s.product === "Widget"))) / sumRevenue(sales)), N(0.051));
const isbnPrefixes = ["978030640615", "978186197271", "979100000000", "978000000000"];
const isbnCheck = (p: string) => (10 - ([...p].reduce((a, c, i) => a + +c * (i % 2 ? 3 : 1), 0) % 10)) % 10;
add("validation", "easy", true, `Compute the ISBN-13 check digit for each of these 12-digit prefixes: ${JSON.stringify(isbnPrefixes)}.`, [], "a JSON array of numbers (0-9), in list order", isbnPrefixes.map(isbnCheck), J());
// 50
const chain: string[] = [];
for (let e = emps.find((x) => x.id === 17)!; e.manager_id !== null; ) { e = emps.find((x) => x.id === e.manager_id)!; chain.push(e.name); }
add("employees", "medium", true, "In data/employees.csv, list the management chain above employee id 17: their manager, that person's manager, and so on up to the person with no manager.", ["employees.csv"], "a JSON array of names, direct manager first", chain, J());
add("numbers", "medium", true, "What is the 90th Fibonacci number, with F(0) = 0 and F(1) = 1? It is larger than 2^53, so give it exactly.", [], "a JSON string of decimal digits (a string, so no precision is lost)", fib(90), S());
const secret = caesar("The quick brown fox jumps over the lazy dog.", 3);
add("text", "easy", true, `This text was encoded with a Caesar cipher, shift 3 (letters moved 3 places forward, case kept). Decode it: ${JSON.stringify(secret)}`, [], "a JSON string", "The quick brown fox jumps over the lazy dog.", S());
let bd = day("2026-12-18"), left = 10;
while (left) { bd += DAY; if (![0, 6].includes(new Date(bd).getUTCDay())) left--; }
add("dates", "medium", true, "What date is 10 business days after 2026-12-18? Business days are Monday to Friday; ignore public holidays.", [], 'a JSON string "YYYY-MM-DD"', iso(bd), S());
add("temps", "easy", true, "Convert every Riga temperature in data/temps.csv to Fahrenheit (F = C × 9/5 + 32) and give their average, rounded to 1 decimal.", ["temps.csv"], "a JSON number", r1(tempsOf("Riga").reduce((a, t) => a + t.temp_c * 1.8 + 32, 0) / 14), N(0.051));
// 55
const pivot: Record<string, Record<string, number>> = {};
for (const [r, rows] of Object.entries(groupBy(sales, (s) => s.region))) pivot[r] = sortedEntries(Object.fromEntries(Object.entries(groupBy(rows, (s) => s.product)).map(([p, pr]) => [p, sumRevenue(pr)])));
add("sales", "hard", true, "Build a pivot of data/sales.csv: total revenue (units × unit_price) per region and product. Include only region/product combinations that appear in the data.", ["sales.csv"], 'a JSON object {region: {product: revenue}}, revenue rounded to 2 decimals', sortedEntries(pivot), J(0.006));
add("trivial", "easy", false, "Which region is in the first data row (the row after the header) of data/sales.csv?", ["sales.csv"], "a JSON string", sales[0].region, S(true));
add("logs", "medium", true, "How many seconds are there between the first and the last ERROR line in data/server.log (by timestamp)?", ["server.log"], "a JSON number", (Date.parse(errors.at(-1)!.ts) - Date.parse(errors[0].ts)) / 1000, N());
add("numbers", "easy", true, "Write 3999, 4 and 90 in Roman numerals.", [], "a JSON array of strings, in that order", [3999, 4, 90].map(toRoman), J());
add("currency", "hard", true, `What is the total of all transactions in data/transactions.csv expressed in USD? Use data/rates.json (convert each amount to EUR, then EUR to USD). ${R2}`, ["transactions.csv", "rates.json"], "a JSON number, rounded to 2 decimals", r2(txs.reduce((s, t) => s + toEur(t) * RATES.USD, 0)), N(0.011));
// 60
add("employees", "easy", true, "What is the median salary of all employees in data/employees.csv? With an even number of employees, the median is the mean of the two middle values.", ["employees.csv"], "a JSON number", median(emps.map((e) => e.salary)), N(0.001));

const tasks: Task[] = defs.map((d, i) => ({ id: `t${String(i + 1).padStart(2, "0")}`, ...d }));
writeFileSync(path.join(HERE, "tasks.jsonl"), tasks.map((t) => JSON.stringify(t)).join("\n") + "\n", "utf8");
console.log(`Wrote ${tasks.length} tasks to bench/tasks.jsonl and ${written.size} data files to bench/data/.`);
