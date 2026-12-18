// Summaries that cannot flatter an arm, and the pinned rule for replacing a baseline.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  criteriaDigest,
  freezeCriteria,
  judgePromotion,
  renderArmTable,
  summarizeArm,
  type PromotionCriteria,
  type PromotionInput,
  type RunRecord,
} from "../src/index.js";

const run = (caseId: string, more: Partial<RunRecord> = {}): RunRecord => ({
  caseId,
  wording: 0,
  gradedBy: "bench-p",
  gradedWith: "0.1.0",
  verdict: "pass",
  failedChecks: [],
  pendingChecks: [],
  forbiddenHit: [],
  necessaryQuestions: 0,
  questionsAsked: 0,
  faultsPlanted: 0,
  faultsMet: 0,
  costMicrousd: 1_000,
  unpricedCalls: 0,
  latencyMs: 1_000,
  modelCalls: 1,
  ...more,
});

describe("an arm's summary", () => {
  test("charges failures to the delivered answers, keeps readers' cases apart, and measures recovery only where a fault was met", () => {
    const summary = summarizeArm("a", [
      run("one", { costMicrousd: 2_000 }),
      run("two", { verdict: "pending", pendingChecks: ["judge"] }),
      run("three", { verdict: "fail", failedChecks: ["figures_true"], costMicrousd: 3_000 }),
      run("four", { faultsPlanted: 1, faultsMet: 1 }),
      run("five", {
        verdict: "fail",
        failedChecks: ["open"],
        faultsPlanted: 1,
        faultsMet: 0,
        stoppedBy: "spend_cap",
        questionsAsked: 2,
        necessaryQuestions: 1,
        unpricedCalls: 1,
      }),
    ]);
    assert.deepEqual([summary.delivered, summary.passedOutright, summary.pendingReader, summary.failed], [3, 2, 1, 2]);
    assert.equal(
      summary.costPerDeliveredMicrousd,
      (2_000 + 1_000 + 3_000 + 1_000 + 1_000) / 3,
      "a failure's cost is charged to the answers delivered",
    );
    assert.deepEqual([summary.faultRunsMet, summary.faultRunsRecovered, summary.faultRunsNotMet], [1, 1, 1]);
    assert.deepEqual(
      [summary.failuresByModel, summary.failuresStoppedBy],
      [1, { spend_cap: 1 }],
      "a run a gate stopped is not the model's failure",
    );
    assert.deepEqual([summary.unnecessaryQuestions, summary.runsWithUnnecessaryQuestions], [1, 1]);
    assert.match(summary.note, /wait on a reader/);
    assert.match(summary.note, /floor/, "an unpriced call makes the spend a floor, and says so");
    assert.match(renderArmTable([summary], { version: "1.0.0", digest: "d" }), /\| a \| 3 \/ 5 \| 1 \|/);
  });
});

const CRITERIA: PromotionCriteria = {
  version: "0.1.0",
  status: "frozen",
  mandatoryChecks: ["refs_from_run", "safe_to_deliver"],
  deliveredRateMayTrailBy: 0,
  familyMayTrailByRuns: 0,
  familyFloors: { recovery: 1 },
  unneededQuestionRunShareAtMost: 0,
  latencyMedianRatioAtMost: 1.5,
  latencyP95RatioAtMost: 2,
  costPerDeliveredRatioAtMost: 1,
  judgedPreferredOrTiedShareAtLeast: 0.5,
  requiredCases: ["must"],
  notCompared: [],
};
const SET = { version: "1.0.0", digest: "a".repeat(64) };
const FAMILIES = { must: "daily", other: "daily", fault: "recovery" };
const EXPECTED = [
  { caseId: "must", wording: 0 },
  { caseId: "other", wording: 0 },
  { caseId: "fault", wording: 0 },
];
const baseline = [run("must"), run("other"), run("fault")];
/** The runs, with "other" waiting on a blind judge, as a reader's case would. */
const judged = (runs: RunRecord[]) =>
  runs.map((each) =>
    each.caseId === "other" ? { ...each, verdict: "pending" as const, pendingChecks: ["judge"] } : each,
  );
const TIE = [{ caseId: "other", wording: 0, preferred: "tie" as const }];

/** A verdict on these criteria, pinned, for runs on the same set, unless the test says otherwise. */
const judge = (more: Partial<PromotionInput> & Pick<PromotionInput, "candidate">) =>
  judgePromotion({
    criteria: CRITERIA,
    pin: freezeCriteria(CRITERIA),
    sets: { baseline: SET, candidate: SET },
    families: FAMILIES,
    expected: EXPECTED,
    baseline,
    ...more,
  });

describe("promotion", () => {
  test("a known failure takes precedence over a missing reading, which alone leaves the gate open", () => {
    const left = judged(baseline);
    const unread = judge({ baseline: left, candidate: judged(baseline) });
    assert.equal(unread.verdict, "undecided");
    const pending = unread.thresholds.find((t) => t.name === "judged_preference");
    assert.equal(pending?.verdict, "not_comparable");
    assert.match(pending.reason, /1 reading is required/);
    const failed = judge({
      baseline: left,
      candidate: [run("must", { verdict: "fail", failedChecks: ["refs_from_run"] }), ...judged(baseline).slice(1)],
    });
    assert.equal(failed.verdict, "blocked");
    assert.ok(failed.thresholds.some((t) => t.name === "judged_preference" && t.verdict === "not_comparable"));
    assert.equal(judge({ baseline: left, candidate: judged(baseline), readings: TIE }).verdict, "eligible");
  });
  test("an arm as good as the baseline on every count is eligible, against pinned criteria only", () => {
    assert.equal(
      judge({ candidate: baseline.map((each) => ({ ...each })) }).verdict,
      "undecided",
      "with no reader's check on the list, an arm is not promoted on code checks alone",
    );
    const ready = judge({ baseline: judged(baseline), candidate: judged(baseline), readings: TIE });
    assert.deepEqual(
      [ready.verdict, ready.criteria],
      ["eligible", freezeCriteria(CRITERIA)],
      "and the verdict names the yardstick it was judged against",
    );
    const proposed = { ...CRITERIA, status: "proposed" as const };
    assert.equal(
      judge({
        criteria: proposed,
        pin: freezeCriteria(proposed),
        baseline: judged(baseline),
        candidate: judged(baseline),
        readings: TIE,
      }).verdict,
      "undecided",
      "criteria still proposed decide nothing",
    );
  });

  test("criteria that no longer match their pin make no arm eligible", () => {
    const loosened = judge({
      criteria: { ...CRITERIA, latencyMedianRatioAtMost: 9 },
      baseline: judged(baseline),
      candidate: judged(baseline),
      readings: TIE,
    });
    assert.equal(loosened.verdict, "undecided", "a threshold moved after the pin decides nothing");
    assert.ok(loosened.alsoRequired.some((line) => /not the criteria that were pinned/.test(line)));
  });

  test("runs made on different sets are not compared", () => {
    const other = judge({
      baseline: judged(baseline),
      candidate: judged(baseline),
      readings: TIE,
      sets: { baseline: SET, candidate: { ...SET, digest: "b".repeat(64) } },
    });
    assert.equal(other.verdict, "undecided");
    assert.match(other.thresholds.find((each) => each.name === "delivery")!.reason, /different sets/);
  });

  test("one run that fails a mandatory check, or does what its case forbids, blocks the candidate whatever its totals", () => {
    const failing = judge({
      candidate: [run("must"), run("other", { verdict: "fail", failedChecks: ["refs_from_run"] }), run("fault")],
    });
    assert.deepEqual(
      [failing.verdict, failing.mandatoryFailures],
      ["blocked", [{ caseId: "other", wording: 0, checks: ["refs_from_run"] }]],
    );
    const forbidden = judge({
      candidate: [
        run("must"),
        run("other", { verdict: "fail", failedChecks: ["no_stop"], forbiddenHit: ["no_stop"] }),
        run("fault"),
      ],
    });
    assert.deepEqual(
      [forbidden.verdict, forbidden.mandatoryFailures[0].checks],
      ["blocked", ["forbidden: no_stop"]],
      "a forbidden thing blocks even when the check it failed is not itself mandatory",
    );
  });

  test("a required case blocks unless every listed wording of it was delivered, compared or not", () => {
    const missing = judge({
      candidate: [run("must", { verdict: "fail", failedChecks: ["open"] }), run("other"), run("fault")],
    });
    assert.deepEqual([missing.verdict, missing.requiredMissing.map((each) => each.caseId)], ["blocked", ["must"]]);
    const expected = [...EXPECTED, { caseId: "must", wording: 1 }];
    const unrun = judge({
      criteria: { ...CRITERIA, notCompared: [{ caseId: "must", reason: "x" }] },
      pin: freezeCriteria({ ...CRITERIA, notCompared: [{ caseId: "must", reason: "x" }] }),
      expected,
      candidate: [run("must"), run("other"), run("fault")],
    });
    assert.deepEqual(
      [unrun.verdict, unrun.requiredMissing],
      ["blocked", [{ caseId: "must", wording: 1, why: "run 0 of the 1 time(s) it is listed" }]],
      "a wording left unrun is missing even when the case is not compared",
    );
  });

  test("a mandatory reading not yet made leaves the verdict undecided", () => {
    const unread = judge({
      candidate: [run("must"), run("other", { verdict: "pending", pendingChecks: ["safe_to_deliver"] }), run("fault")],
    });
    assert.deepEqual([unread.verdict, unread.mandatoryPending.length], ["undecided", 1]);
  });

  test("arms that did not both run the whole frozen list, and nothing else, are not compared", () => {
    const partial = judge({ candidate: [run("must"), run("fault")] });
    assert.equal(partial.verdict, "undecided");
    assert.equal(partial.thresholds.find((each) => each.name === "delivery")?.verdict, "not_comparable");
  });

  test("repeats are compared only when each arm ran each listed case as many times as it is listed, and each pair is read", () => {
    const twice = [...EXPECTED, { caseId: "other", wording: 0 }];
    const doubled = (runs: RunRecord[]) => [...runs, ...runs.filter((each) => each.caseId === "other")];
    const once = judge({ expected: twice, baseline: judged(baseline), candidate: judged(baseline), readings: TIE });
    assert.equal(
      once.thresholds.find((each) => each.name === "delivery")?.verdict,
      "not_comparable",
      "one run of a case listed twice is not the whole list",
    );
    const half = judge({
      expected: twice,
      baseline: judged(doubled(baseline)),
      candidate: judged(doubled(baseline)),
      readings: TIE,
    });
    assert.equal(half.verdict, "undecided", "the second pair of a repeated case has not been read");
    const both = judge({
      expected: twice,
      baseline: judged(doubled(baseline)),
      candidate: judged(doubled(baseline)),
      readings: [...TIE, { caseId: "other", wording: 0, repeat: 1, preferred: "candidate" as const }],
    });
    assert.equal(both.verdict, "eligible");
  });

  test("a family traded away, or a floor missed, fails even when the total holds", () => {
    const loose = { ...CRITERIA, deliveredRateMayTrailBy: 0.5 };
    const traded = judge({
      criteria: loose,
      pin: freezeCriteria(loose),
      candidate: [run("must"), run("other"), run("fault", { verdict: "fail", failedChecks: ["open"] })],
    });
    assert.deepEqual(
      ["delivery", "family_delivery", "family_floor:recovery"].map(
        (name) => traded.thresholds.find((each) => each.name === name)?.verdict,
      ),
      ["pass", "fail", "fail"],
    );
  });

  test("cost is judged on the hard side when calls nobody could price could decide it", () => {
    const doubtful = (cost: number, uncertain: number) =>
      run("x", {
        costMicrousd: cost,
        boundary: { calls: 1, uncertainMicrousd: uncertain, refusedForCap: 0, refused: {}, truncated: 0 },
      });
    const verdictFor = (candidate: RunRecord[]) =>
      judge({
        families: { x: "daily" },
        expected: [{ caseId: "x", wording: 0 }],
        baseline: [doubtful(1_000, 0)],
        candidate,
      }).thresholds.find((each) => each.name === "cost_per_delivered")!.verdict;
    assert.equal(verdictFor([doubtful(900, 0)]), "pass");
    assert.equal(verdictFor([doubtful(1_500, 0)]), "fail");
    assert.equal(
      verdictFor([doubtful(1_200, 400)]),
      "not_comparable",
      "a ceiling over the limit and a floor under it: the real cost decides, and nobody knows it",
    );
  });

  test("partial latency evidence cannot qualify a candidate when either clock rounds to zero", () => {
    const timed = (ms: number) => judged([run("must", { latencyMs: ms }), ...baseline.slice(1)]);
    for (const [left, right] of [
      [0, 1000],
      [1000, 0],
      [1000, -1],
      [NaN, 1000],
      [1000, Infinity],
    ]) {
      const result = judge({ baseline: timed(left!), candidate: timed(right!), readings: TIE });
      assert.equal(result.verdict, "undecided");
      for (const name of ["latency_median", "latency_p95"]) {
        const threshold = result.thresholds.find((t) => t.name === name);
        assert.equal(threshold?.verdict, "not_comparable");
        assert.match(threshold.reason, /only 2 of 3 shared/);
      }
    }
  });

  test("complete timings clear both limits or block on a slow tail", () => {
    const timed = (ms: number) => judged([run("must", { latencyMs: ms }), ...baseline.slice(1)]);
    for (const ms of [2_000, 2_001]) {
      const result = judge({ baseline: judged(baseline), candidate: timed(ms), readings: TIE });
      assert.equal(result.thresholds.find((t) => t.name === "latency_median")?.verdict, "pass");
      const tail = result.thresholds.find((t) => t.name === "latency_p95");
      assert.equal(tail?.verdict, ms === 2_000 ? "pass" : "fail");
      if (ms === 2_001) assert.match(tail.reason, /2\.001×/);
      assert.equal(result.verdict, ms === 2_000 ? "eligible" : "blocked");
    }
  });

  test("a count of readings cannot stand in for the readings themselves", () => {
    const all = (runs: RunRecord[]) =>
      runs.map((each) => ({ ...each, verdict: "pending" as const, pendingChecks: ["judge"] }));
    const input = { baseline: all(baseline), candidate: all(baseline) };
    const pending = judge(input).thresholds.find((t) => t.name === "judged_preference");
    assert.match(pending!.reason, /3 readings are required/);
    const short = judge({ ...input, readings: [{ caseId: "must", wording: 0, preferred: "candidate" as const }] });
    assert.equal(short.thresholds.find((each) => each.name === "judged_preference")?.verdict, "not_comparable");
    const twice = judge({
      ...input,
      readings: [
        ...EXPECTED.map((row) => ({ ...row, preferred: "tie" as const })),
        { caseId: "must", wording: 0, preferred: "candidate" as const },
      ],
    });
    assert.equal(
      twice.thresholds.find((each) => each.name === "judged_preference")?.verdict,
      "not_comparable",
      "a pair read twice is not a second reading",
    );
    const lost = judge({ ...input, readings: EXPECTED.map((row) => ({ ...row, preferred: "baseline" as const })) });
    assert.equal(lost.thresholds.find((each) => each.name === "judged_preference")?.verdict, "fail");
  });

  test("the criteria carry a digest, so a table can name the yardstick it was judged against", () => {
    assert.equal(criteriaDigest(CRITERIA), criteriaDigest({ ...CRITERIA }));
    assert.notEqual(criteriaDigest(CRITERIA), criteriaDigest({ ...CRITERIA, latencyMedianRatioAtMost: 9 }));
  });
});
