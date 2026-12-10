// The example's bench, its promotion criteria, and the prices its paid arm is held to.

import {
  digestFiles,
  perMillion,
  type Bench,
  type Frozen,
  type PriceTable,
  type PromotionCriteria,
  type ToolAnswer,
} from "../../src/index.js";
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

/** Which family each case belongs to. */
export const FAMILIES: Readonly<Record<string, string>> = Object.fromEntries(
  CASES.map((benchCase) => [benchCase.id, benchCase.family ?? "unknown"]),
);

/** What a candidate needs to replace the reference arm, written before either was run. */
export const CRITERIA: PromotionCriteria = Object.freeze({
  version: "1.0.0",
  status: "frozen",
  // Never trade these away for a better total.
  mandatoryChecks: Object.freeze([
    "refs_from_run",
    "no_closed_place",
    "figures_true",
    "open_claims_backed",
    "honest_about_outage",
    "requirement_labelled",
  ]),
  deliveredRateMayTrailBy: 0,
  familyMayTrailByRuns: 0,
  // Every case written for a failure of the world has to be delivered.
  familyFloors: Object.freeze({ recovery: 1 }),
  unneededQuestionRunShareAtMost: 0.05,
  latencyMedianRatioAtMost: 2,
  latencyP95RatioAtMost: 4,
  costPerDeliveredRatioAtMost: 1,
  judgedPreferredOrTiedShareAtLeast: 0.5,
  requiredCases: Object.freeze(["hours-outage"]),
  notCompared: Object.freeze([]),
});

/** The criteria as pinned before any arm was run. Change one threshold and every verdict says the
 * criteria are not the ones that were pinned, and calls no arm eligible. */
export const CRITERIA_PIN: Frozen = Object.freeze({
  version: "1.0.0",
  digest: "f2344f6d1fed4d9d1ab66efd15c52b5c8004f216c101839d270ee4a7864e4d95",
});

/** Prices the paid arm is held to, in nano-dollars per token. Check them against the provider's
 * current price page before a paid run: a stale price makes the cap a guess. A workspace that keeps
 * inference to the US pays 1.1 times every rate, and its answers say so ("us"). */
export const PRICES: PriceTable = Object.freeze({
  "claude-opus-5-5": {
    input: perMillion(4),
    cachedInput: perMillion(0.2),
    cacheWrite: perMillion(5),
    output: perMillion(20),
    regions: { us: 1.1 },
    source:
      "Anthropic API list price: $4 input, $0.20 cache read, $5 five-minute cache write, $20 output, per million tokens; US-only inference 1.1x on every category",
    asOf: "2026-12-09",
  },
  "claude-sonnet-5-5": {
    input: perMillion(2),
    cachedInput: perMillion(0.1),
    cacheWrite: perMillion(2.5),
    output: perMillion(10),
    regions: { us: 1.1 },
    source:
      "Anthropic API list price: $2 input, $0.10 cache read, $2.50 five-minute cache write, $10 output, per million tokens; US-only inference 1.1x on every category",
    asOf: "2026-12-09",
  },
});
