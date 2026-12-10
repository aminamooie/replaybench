// The example's bench: the town, its tools, the cases and the checks, wired together.
//
// The files that answer and grade are named by a digest (`BENCH_CODE`), and every record carries it.
// Only those files are in it: the promotion criteria have a pin of their own (criteria.ts), and the
// prices a paid run is held to are part of its configuration (prices.ts), so neither moves the digest.

import { digestFiles, type Bench, type ToolAnswer } from "../../src/index.js";
import { CASES, FROZEN, WORLDS } from "./cases.js";
import { CHECKS, failedOuting, outingProblem, type Outing } from "./checks.js";
import { TOOLS, type Town, type TownTools } from "./town.js";

/** Only a search hands an arm a place. An hours check or a route only echoes the refs it was asked about. */
const refsOf = (tool: string, answer: ToolAnswer): string[] =>
  tool === "searchNear" && answer.status === "ok"
    ? (answer.results as ReadonlyArray<{ ref: string }>).map((row) => row.ref)
    : [];

/** The code that answers and grades: the town and its tools, the cases, the checks, and this wiring. */
export const BENCH_CODE = digestFiles(new URL(".", import.meta.url), ["bench.ts", "cases.ts", "checks.ts", "town.ts"]);

export const BENCH: Bench<Town, TownTools, Outing> = {
  frozen: FROZEN,
  code: BENCH_CODE,
  cases: CASES,
  worlds: WORLDS,
  tools: TOOLS,
  checks: CHECKS,
  failedOutcome: () => failedOuting(),
  outcomeProblem: outingProblem,
  refsOf,
};
