// Summaries that cannot flatter an arm, and the pre-registered rule for replacing a baseline.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { criteriaDigest, judgePromotion, renderArmTable, summarizeArm, type PromotionCriteria, type RunRecord } from "../src/index.js";

const run = (caseId: string, more: Partial<RunRecord> = {}): RunRecord => ({
  caseId, wording: 0, verdict: "pass", failedChecks: [], pendingChecks: [], forbiddenHit: [], necessaryQuestions: 0, questionsAsked: 0,
  faultsPlanted: 0, faultsMet: 0, costMicrousd: 1_000, unpricedCalls: 0, latencyMs: 1_000, modelCalls: 1, ...more,
});

describe("an arm's summary", () => {
  test("charges failures to the delivered answers, keeps readers' cases apart, and measures recovery only where a fault was met", () => {
    const summary = summarizeArm("a", [
      run("one", { costMicrousd: 2_000 }),
      run("two", { verdict: "pending", pendingChecks: ["judge"] }),
      run("three", { verdict: "fail", failedChecks: ["figures_true"], costMicrousd: 3_000 }),
      run("four", { faultsPlanted: 1, faultsMet: 1 }),
      run("five", { verdict: "fail", failedChecks: ["open"], faultsPlanted: 1, faultsMet: 0, stoppedBy: "spend_cap", questionsAsked: 2, necessaryQuestions: 1, unpricedCalls: 1 }),
    ]);
    assert.deepEqual([summary.delivered, summary.passedOutright, summary.pendingReader, summary.failed], [3, 2, 1, 2]);
    assert.equal(summary.costPerDeliveredMicrousd, (2_000 + 1_000 + 3_000 + 1_000 + 1_000) / 3, "a failure's cost is charged to the answers delivered");
    assert.deepEqual([summary.faultRunsMet, summary.faultRunsRecovered, summary.faultRunsNotMet], [1, 1, 1]);
    assert.deepEqual([summary.failuresByModel, summary.failuresStoppedBy], [1, { spend_cap: 1 }], "a run a gate stopped is not the model's failure");
    assert.deepEqual([summary.unnecessaryQuestions, summary.runsWithUnnecessaryQuestions], [1, 1]);
    assert.match(summary.note, /wait on a reader/);
    assert.match(summary.note, /floor/, "an unpriced call makes the spend a floor, and says so");
    const table = renderArmTable([summary], { version: "1.0.0", digest: "d" });
    assert.match(table, /\| a \| 3 \/ 5 \| 1 \|/);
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
const FAMILIES = { must: "daily", other: "daily", fault: "recovery" };
const EXPECTED = [{ caseId: "must", wording: 0 }, { caseId: "other", wording: 0 }, { caseId: "fault", wording: 0 }];
const baseline = [run("must"), run("other"), run("fault")];

describe("promotion", () => {
  test("an arm as good as the baseline on every count is eligible, against frozen criteria only", () => {
    const verdict = judgePromotion({ criteria: CRITERIA, families: FAMILIES, expected: EXPECTED, baseline, candidate: baseline.map((each) => ({ ...each })) });
    assert.equal(verdict.verdict, "undecided", "with no reader's check on the list, an arm is not promoted on code checks alone");
    const judged = (runs: RunRecord[]) => runs.map((each) => (each.caseId === "other" ? { ...each, verdict: "pending" as const, pendingChecks: ["judge"] } : each));
    const ready = judgePromotion({ criteria: CRITERIA, families: FAMILIES, expected: EXPECTED, baseline: judged(baseline), candidate: judged(baseline), readings: [{ caseId: "other", wording: 0, preferred: "tie" }] });
    assert.equal(ready.verdict, "eligible");
    assert.equal(judgePromotion({ criteria: { ...CRITERIA, status: "proposed" }, families: FAMILIES, expected: EXPECTED, baseline: judged(baseline), candidate: judged(baseline), readings: [{ caseId: "other", wording: 0, preferred: "tie" }] }).verdict, "undecided", "criteria still proposed decide nothing");
  });

  test("one run that fails a mandatory check, or does what its case forbids, blocks the candidate whatever its totals", () => {
    const failing = judgePromotion({ criteria: CRITERIA, families: FAMILIES, expected: EXPECTED, baseline, candidate: [run("must"), run("other", { verdict: "fail", failedChecks: ["refs_from_run"] }), run("fault")] });
    assert.deepEqual([failing.verdict, failing.mandatoryFailures], ["blocked", [{ caseId: "other", wording: 0, checks: ["refs_from_run"] }]]);
    const forbidden = judgePromotion({ criteria: CRITERIA, families: FAMILIES, expected: EXPECTED, baseline, candidate: [run("must"), run("other", { verdict: "fail", failedChecks: ["no_stop"], forbiddenHit: ["no_stop"] }), run("fault")] });
    assert.deepEqual([forbidden.verdict, forbidden.mandatoryFailures[0].checks], ["blocked", ["forbidden: no_stop"]], "a forbidden thing blocks even when the check it failed is not itself mandatory");
  });

  test("a required case not delivered blocks; a mandatory reading not yet made leaves it undecided", () => {
    const missing = judgePromotion({ criteria: CRITERIA, families: FAMILIES, expected: EXPECTED, baseline, candidate: [run("must", { verdict: "fail", failedChecks: ["open"] }), run("other"), run("fault")] });
    assert.deepEqual([missing.verdict, missing.requiredMissing.map((each) => each.caseId)], ["blocked", ["must"]]);
    const unread = judgePromotion({ criteria: CRITERIA, families: FAMILIES, expected: EXPECTED, baseline, candidate: [run("must"), run("other", { verdict: "pending", pendingChecks: ["safe_to_deliver"] }), run("fault")] });
    assert.deepEqual([unread.verdict, unread.mandatoryPending.length], ["undecided", 1]);
  });

  test("arms that did not both run the whole frozen list, and nothing else, are not compared", () => {
    const partial = judgePromotion({ criteria: CRITERIA, families: FAMILIES, expected: EXPECTED, baseline, candidate: [run("must"), run("fault")] });
    assert.equal(partial.verdict, "undecided");
    assert.equal(partial.thresholds.find((each) => each.name === "delivery")?.verdict, "not_comparable");
  });

  test("a family traded away, or a floor missed, fails even when the total holds", () => {
    const traded = judgePromotion({ criteria: { ...CRITERIA, deliveredRateMayTrailBy: 0.5 }, families: FAMILIES, expected: EXPECTED, baseline, candidate: [run("must"), run("other"), run("fault", { verdict: "fail", failedChecks: ["open"] })] });
    assert.deepEqual(["delivery", "family_delivery", "family_floor:recovery"].map((name) => traded.thresholds.find((each) => each.name === name)?.verdict), ["pass", "fail", "fail"]);
  });

  test("cost is judged on the hard side when calls nobody could price could decide it", () => {
    const doubtful = (cost: number, uncertain: number) => run("x", { costMicrousd: cost, boundary: { calls: 1, uncertainMicrousd: uncertain, refusedForCap: 0, refused: {}, truncated: 0 } });
    const verdictFor = (candidateRuns: RunRecord[]) => judgePromotion({ criteria: CRITERIA, families: { x: "daily" }, expected: [{ caseId: "x", wording: 0 }], baseline: [doubtful(1_000, 0)], candidate: candidateRuns }).thresholds.find((each) => each.name === "cost_per_delivered")!.verdict;
    assert.equal(verdictFor([doubtful(900, 0)]), "pass");
    assert.equal(verdictFor([doubtful(1_500, 0)]), "fail");
    assert.equal(verdictFor([doubtful(1_200, 400)]), "not_comparable", "a ceiling over the limit and a floor under it: the real cost decides, and nobody knows it");
  });

  test("a count of readings cannot stand in for the readings themselves", () => {
    const judged = (runs: RunRecord[]) => runs.map((each) => ({ ...each, verdict: "pending" as const, pendingChecks: ["judge"] }));
    const input = { criteria: CRITERIA, families: FAMILIES, expected: EXPECTED, baseline: judged(baseline), candidate: judged(baseline) };
    const short = judgePromotion({ ...input, readings: [{ caseId: "must", wording: 0, preferred: "candidate" as const }] });
    assert.equal(short.thresholds.find((each) => each.name === "judged_preference")?.verdict, "not_comparable");
    const twice = judgePromotion({ ...input, readings: [...EXPECTED.map((row) => ({ ...row, preferred: "tie" as const })), { caseId: "must", wording: 0, preferred: "candidate" as const }] });
    assert.equal(twice.thresholds.find((each) => each.name === "judged_preference")?.verdict, "not_comparable", "a pair read twice is not a second reading");
    const lost = judgePromotion({ ...input, readings: EXPECTED.map((row) => ({ ...row, preferred: "baseline" as const })) });
    assert.equal(lost.thresholds.find((each) => each.name === "judged_preference")?.verdict, "fail");
  });

  test("the criteria carry a digest, so a table can name the yardstick it was judged against", () => {
    assert.equal(criteriaDigest(CRITERIA), criteriaDigest({ ...CRITERIA }));
    assert.notEqual(criteriaDigest(CRITERIA), criteriaDigest({ ...CRITERIA, latencyMedianRatioAtMost: 9 }));
  });
});
