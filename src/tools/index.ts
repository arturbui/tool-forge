// The meta-tool registry: every forge_* tool, in the order tools/list reports them.
// To add a meta-tool, create a module exporting `definition` and `handle`, then list it here.
import * as addTests from "./add_tests.js";
import * as createTool from "./create_tool.js";
import * as deprecate from "./deprecate.js";
import * as findSimilar from "./find_similar.js";
import * as inspect from "./inspect.js";
import * as list from "./list.js";
import * as publish from "./publish.js";
import * as reject from "./reject.js";
import * as removeTests from "./remove_tests.js";
import * as reportGap from "./report_gap.js";
import * as review from "./review.js";
import * as run from "./run.js";
import type { MetaTool } from "./shared.js";

export const META_TOOLS: readonly MetaTool[] = [
  list,
  reportGap,
  inspect,
  createTool,
  addTests,
  removeTests,
  review,
  publish,
  reject,
  findSimilar,
  deprecate,
  run,
];

export const META_BY_NAME: ReadonlyMap<string, MetaTool> = new Map(META_TOOLS.map((t) => [t.definition.name, t]));
