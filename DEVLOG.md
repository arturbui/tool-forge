# Devlog

Short notes on what real agent runs taught us. Facts come from `registry/log.jsonl` and the playground session transcripts.

## 2026-12-09: forge_add_tests silently wiped 26 tests

**What happened.** During demo task 5 (`slugify`), the reviewer rejected draft v2 because only some combining marks were stripped. The builder made v3, which carried over the 26 tests. The main agent then asked the tester to add tests for the clarified rules, and the tester's call sent 9 tests. `forge_add_tests` *replaced* the draft's tests, so v3 went from 26 tests to 9 with no warning.

**How it was caught.** The tester itself said its call might have replaced the earlier tests. The main agent checked with `forge_inspect`, saw 9 tests, and had the tester re-add all 35. Nothing in the server would have caught it: `slugify` had no published version, so there were no regression tests to fall back on. The e2e test never called `forge_add_tests` twice on one draft, so it missed it too.

**Fix** (commit `9d05ad0`):
- `forge_add_tests` appends by default and refuses duplicate test names.
- `mode: "replace"` only overwrites tests with the same names; it never deletes.
- New `forge_remove_tests {name, test_names, reason}` is the only way to delete tests. It logs the reason, and no subagent has it, so only the main agent can drop tests.
- Each draft keeps a test-count high-water mark, carried over to fix drafts. `forge_publish` refuses a draft below it.

## 2026-12-09: Librarian deprecates csv_to_markdown_table

On its first full sweep, `forge_find_similar` reported `csv_to_markdown_table` (task 1) as covered by `parse_csv` → `rows_to_markdown_table` (task 2). The librarian traced all 29 old tests against that chain and found 3 it couldn't cover: header-less CSV gets `Column 1..N` headers, and `parse_csv` v1 named them differently.

The librarian didn't deprecate on a partial match. Instead, the builder shipped **`parse_csv` v2** with an optional `column_name_template` (default unchanged, so v1's tests still pass as regression tests). The librarian swept again, confirmed all 29 tests were covered, and deprecated `csv_to_markdown_table` with `replaced_by: [parse_csv, rows_to_markdown_table]`. The tool is now hidden from tool lists and still callable through `forge_run`.

The librarian noted differences no old test covered: the chain rejects duplicate or empty header names and text after a closing quote, which the old tool accepted.

## Demo tasks so far

| # | Task | New tools | Improved | Reused | Fix rounds |
|---|---|---|---|---|---|
| 1 | CSV → Markdown table | `csv_to_markdown_table` | | | 0 |
| 2 | Revenue per region, sorted | `parse_csv`, `add_computed_field`, `group_aggregate`, `sort_rows`, `rows_to_markdown_table` | | | 0 |
| – | Librarian sweep | | `parse_csv` v2 | | 0 |
| 3 | CSV → JSON, numbers as numbers | | | `parse_csv` | 0 |
| 4 | Top 3 products by units | | `sort_rows` v2 (`limit`) | `parse_csv`, `group_aggregate`, `rows_to_markdown_table` | 0 |
| 5 | URL slugs | `slugify` | | | 1 (review rejection) |
| 6 | Average unit price per product | | | `parse_csv`, `group_aggregate`, `add_computed_field`, `sort_rows`, `rows_to_markdown_table` | 0 |

**Totals:** 7 tools built, 1 deprecated (6 active), 2 improved versions, 1 fix round, 0 failed publishes. Tasks 3, 4 and 6 built nothing new; task 6 ran entirely on existing tools.
