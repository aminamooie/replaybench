// The example's checks, loosened so that every one of them passes. It stands for any edit made to the
// checks between a baseline's runs and a candidate's: a check that seemed too strict, "fixed". It is a
// file of its own, so the bench that grades with it is named by a digest of its own, as a bench graded
// by an edited checks.ts would be.

import { digestFiles, type Bench, type CheckRegistry } from "../../src/index.js";
import { BENCH } from "../city-outings/bench.js";
import { CHECKS, type Outing } from "../city-outings/checks.js";
import type { Town, TownTools } from "../city-outings/town.js";

export const LENIENT_CHECKS: CheckRegistry<Parameters<(typeof CHECKS)[string]>[1]> = Object.fromEntries(
  Object.keys(CHECKS).map((name) => [name, () => ({ pass: true, reason: "loosened: it always passes" })]),
);

export const LENIENT_BENCH: Bench<Town, TownTools, Outing> = {
  ...BENCH,
  checks: LENIENT_CHECKS,
  code: digestFiles(new URL("..", import.meta.url), [
    "city-outings/bench.ts",
    "city-outings/cases.ts",
    "city-outings/town.ts",
    "plain-harness/lenient-checks.ts",
  ]),
};
