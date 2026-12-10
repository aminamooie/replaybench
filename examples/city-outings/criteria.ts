// What a candidate needs to replace the reference arm, written and pinned before either was run.

import type { Frozen, PromotionCriteria } from "../../src/index.js";
import { CASES } from "./cases.js";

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
