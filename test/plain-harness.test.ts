// The controlled fault demonstrations (examples/plain-harness): the same scripted agents under the same
// faults, through a deliberately minimal baseline and through replaybench. The table is what the runs give, exactly: a
// change to either harness, the example or the scripted provider that moves a number fails here. So does
// a README figure that no longer draws what the runs give. One of the demonstrations kills real processes
// with SIGKILL in the middle of a call.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderFaults, runFaults } from "../examples/plain-harness/faults.js";
import { overviewInWords, renderFigures } from "../examples/plain-harness/figures.js";

const TABLE = [
  "| What went wrong | What really happened | Minimal baseline | replaybench |",
  "|---|---|---|---|",
  "| No fault injected (the control) | reference is careful; hasty walks into every trap | reference 12 of 12 delivered, hasty 1 of 12 | reference 12 of 12, hasty 0 of 12: 23 of 24 runs judged alike; not hasty's hours-outage#0, which fails only open_claims_backed |",
  "| Right answers the agent never checked | lucky gives the reference's own answers, with no hours lookup in the run | lucky 12 of 12 delivered: it replaces the reference | 2 of 12 runs fail open_claims_backed; the gate: BLOCKED |",
  "| A check loosened between the baseline's runs and the candidate's | hasty is graded by checks that always pass, the reference by the example's own | hasty 12 of 12 delivered, as many as the reference: it replaces the reference | the gate: UNDECIDED, graded by different code; graded again with the reference's checks, hasty delivers 0 of 12 |",
  "| The process killed in the middle of a paid call, under a $0.1500 cap | the provider ran and billed 5 calls, $0.0500 | records 4 calls, $0.0400: the call in flight is missing | records $0.0756, counting the unresolved call at its maximum of $0.0356 |",
  "| Then started again | the provider billed $0.1600 to the baseline, $0.0900 to replaybench | records $0.1500, billed $0.1600: over the cap by $0.0100; 7 runs made | the interrupted run made again on your say-so (it never decides that alone): records $0.1156, billed $0.0900: within the cap; 4 runs made, since a call is sent only when the most it could cost fits |",
  "| The provider overloaded for one run (529, on both of the SDK's tries) | nothing was wrong with the agent: answered, it delivers every run | files that run as the agent's failure, and never makes it again: 11 of 12 delivered | files it as incomplete (call_failed:529) and stops; started again, makes it: 12 of 12 delivered |",
  "| A cap that runs out, with nothing else wrong | a $0.1050 cap; each call costs $0.0100 | billed $0.1100: over the cap by $0.0050, since it checks the cap before a call, not what the call may cost | billed $0.0700: within the cap, since it holds what a call may cost (up to $0.0358) before sending it |",
].join("\n");

/** The demonstrations, run once for every test here: they take a few seconds, and kill real processes. */
const REPORT = runFaults();
const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const timesIn = (page: string, part: string): number => page.split(part).length - 1;

test("under the same faults, with the agents held the same, the plain harness and replaybench end as the table says", async () => {
  assert.equal(renderFaults((await REPORT).rows), TABLE);
});

test("the README shows that table, once, as the demonstrations' own", () => {
  assert.equal(timesIn(README, TABLE), 1);
});

test("each committed figure is what the demonstrations draw now: npm run figures redraws them", async () => {
  const figures = renderFigures((await REPORT).facts);
  assert.deepEqual(Object.keys(figures).sort(), [
    "budget-tradeoff-dark.svg",
    "budget-tradeoff-small.svg",
    "budget-tradeoff.svg",
    "faults-overview-dark.svg",
    "faults-overview-small-dark.svg",
    "faults-overview-small.svg",
    "faults-overview.svg",
  ]);
  for (const [name, svg] of Object.entries(figures))
    assert.equal(
      readFileSync(new URL(`../docs/figures/${name}`, import.meta.url), "utf8"),
      svg,
      `docs/figures/${name} no longer draws what npm run faults gives: run npm run figures`,
    );
});

test("the README shows each figure once, light and dark", () => {
  assert.equal(timesIn(README, `srcset="docs/figures/budget-tradeoff-small.svg"`), 1);
  for (const name of ["faults-overview", "budget-tradeoff"]) {
    assert.equal(timesIn(README, `srcset="docs/figures/${name}-dark.svg"`), 1, `${name}, dark`);
    assert.equal(timesIn(README, `src="docs/figures/${name}.svg"`), 1, `${name}, light`);
  }
});

test("under 600 px the README shows the overview narrow, and its alt text says all the overview shows", async () => {
  // A <picture> shows its first source whose media match, so the phone's two sources come before the wide dark one.
  const picture = [
    "<picture>",
    '  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/figures/faults-overview-small-dark.svg">',
    '  <source media="(max-width: 600px)" srcset="docs/figures/faults-overview-small.svg">',
    '  <source media="(prefers-color-scheme: dark)" srcset="docs/figures/faults-overview-dark.svg">',
    `  <img src="docs/figures/faults-overview.svg" alt="${overviewInWords((await REPORT).facts)}">`,
    "</picture>",
  ].join("\n");
  assert.equal(timesIn(README, picture), 1, "the overview's <picture>: its sources in this order, and this alt text");
});
