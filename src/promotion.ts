// What it takes for a candidate to replace the baseline: the criteria as data, and one pure function
// that applies them to the two arms' run records.
//
// The criteria are written before any arm is run and carry a digest, so a results table can name the
// criteria it was judged against. While their status is "proposed" no arm is called eligible: they
// have to be frozen first, in writing, before the run they judge. Eligible is not promoted: the
// choice stays with whoever owns the product, on the table and on the answers themselves.
//
// Two layers, and they are different in kind:
//
//   - Mandatory checks fail closed. One run that fails one of them blocks the candidate whatever its
//     totals, and so does one run that did something its case forbids. No comparison is needed.
//   - Thresholds compare the candidate with the baseline on the frozen list of runs: both arms have
//     to have run all of it, and nothing else, on the same set, graded by the same code, each arm's
//     runs made by one version of it. Where a comparison cannot be made (any of those does not hold,
//     nothing was delivered by both, a spend has a call in it whose cost is not known, a blind reading
//     the list calls for is not on file) the threshold is "not comparable", and an arm with one of
//     those is undecided, never eligible.
//
// Three more things keep a total from standing in for what it hides:
//
//   - A mandatory check that is still pending (an answer nobody has read for safety) decides
//     nothing: with one in either arm, the verdict is undecided.
//   - Cases named as required have to be delivered by the candidate outright, in every wording.
//   - Cases one arm cannot be given (a part of the harness that is not built) are named in the
//     criteria, with the reason, and left out of every count for both arms. The mandatory checks
//     still hold on them.

import { checkPin, type Frozen } from "./manifest.js";
import { distinctGradings, gradingInWords, isDelivered, percentile, wasRegraded, type RunRecord } from "./report.js";
import { digestOf } from "./stable.js";

export interface PromotionCriteria {
  version: string;
  /** "proposed" until fixed in writing before the run they judge; an arm is called eligible only against "frozen". */
  status: "proposed" | "frozen";
  /** Checks that fail closed: one failure in one run blocks the candidate. */
  mandatoryChecks: readonly string[];
  /** The candidate's delivered rate may sit below the baseline's by at most this share. */
  deliveredRateMayTrailBy: number;
  /** Within any one family, the candidate may deliver at most this many runs fewer than the baseline. */
  familyMayTrailByRuns: number;
  /** Families the candidate must deliver at least this share of, whatever the baseline does. */
  familyFloors: Readonly<Record<string, number>>;
  /** The share of runs allowed to exceed the question count specified by the case. */
  unneededQuestionRunShareAtMost: number;
  /** On answers both arms delivered: the candidate's time over the baseline's, at the middle and near the top. */
  latencyMedianRatioAtMost: number;
  latencyP95RatioAtMost: number;
  /** Whole spend over answers delivered: the candidate's over the baseline's. */
  costPerDeliveredRatioAtMost: number;
  /** Blind pairwise readings: the share in which the candidate is preferred or tied. */
  judgedPreferredOrTiedShareAtLeast: number;
  /** Cases the candidate has to deliver outright, in every wording, whatever its totals. */
  requiredCases: readonly string[];
  /** Cases left out of every comparison, for both arms, each with the reason. */
  notCompared: ReadonlyArray<{ caseId: string; reason: string }>;
}

/** The criteria's digest, for a results table to name the yardstick it was judged against. */
export const criteriaDigest = (criteria: PromotionCriteria): string => digestOf(criteria);

/** The criteria named the way a frozen set is: by version and digest. Pin this before the runs they
 * judge, and hand the pin to `judgePromotion`: criteria that no longer match it decide nothing. */
export const freezeCriteria = (criteria: PromotionCriteria): Frozen => ({
  version: criteria.version,
  digest: criteriaDigest(criteria),
});

export interface ThresholdResult {
  name: string;
  verdict: "pass" | "fail" | "not_comparable";
  reason: string;
}

export interface PromotionInput {
  criteria: PromotionCriteria;
  /** Which family each case belongs to, by case id. */
  families: Readonly<Record<string, string>>;
  /** The frozen run list: every case and wording both arms have to have run, once for each time it is
   * listed (list a case and wording three times for three repeats). */
  expected: ReadonlyArray<{ caseId: string; wording: number }>;
  baseline: readonly RunRecord[];
  candidate: readonly RunRecord[];
  /** The frozen set each arm's runs were made on. Runs made on different sets are not compared. */
  sets: { baseline: Frozen; candidate: Frozen };
  /** The criteria as they were pinned before the runs (`freezeCriteria`). Criteria that no longer
   * match their pin make no arm eligible. */
  pin: Frozen;
  /** The blind readings: one for each pair of runs both arms delivered that a reader has to judge.
   * A pair is a case and wording, and, when it is listed more than once, the `repeat` (from 0) both
   * runs are. Left out: no judge has run. */
  readings?: ReadonlyArray<{
    caseId: string;
    wording: number;
    repeat?: number;
    preferred: "candidate" | "baseline" | "tie";
  }>;
}

export interface PromotionVerdict {
  verdict: "eligible" | "blocked" | "undecided";
  /** The yardstick this verdict was judged against, for a results table to name. */
  criteria: Frozen;
  /** What graded both arms' runs (the bench's code and replaybench's version), and the version of each
   * arm that made them: null where there is more than one, or none is named. `regraded` counts the runs
   * graded again from their transcripts, by something other than what first graded them. */
  identity: {
    gradedBy: string | null;
    gradedWith: string | null;
    baselineArm: string | null;
    candidateArm: string | null;
    regraded: number;
  };
  /** Candidate runs that failed a mandatory check or did something their case forbids. Any one blocks. */
  mandatoryFailures: Array<{ caseId: string; wording: number; checks: string[] }>;
  /** Runs of either arm that still wait on a mandatory check. Any one keeps the verdict undecided. */
  mandatoryPending: Array<{ arm: "candidate" | "baseline"; caseId: string; wording: number; checks: string[] }>;
  /** Required cases the candidate did not deliver, or did not run. Any one blocks. */
  requiredMissing: Array<{ caseId: string; wording: number; why: string }>;
  /** The cases left out of every comparison, as the criteria name them. */
  notCompared: Array<{ caseId: string; reason: string }>;
  thresholds: ThresholdResult[];
  /** What eligibility does not settle. */
  alsoRequired: string[];
}

const keyOf = (run: { caseId: string; wording: number }): string => `${run.caseId}#${run.wording}`;
const percent = (share: number): string => `${Math.round(share * 1000) / 10}%`;
const median = (values: readonly number[]): number | null =>
  percentile(
    [...values].sort((a, b) => a - b),
    0.5,
  );
const micro = (value: number): string => `${Math.round(value).toLocaleString("en-US")} micro-USD`;

export function judgePromotion(input: PromotionInput): PromotionVerdict {
  const { criteria, families, expected, readings } = input;
  const mandatory = criteria.mandatoryChecks;

  // --- What fails closed, on every run of the candidate ----------------------------------------------------
  const mandatoryFailures = input.candidate.flatMap((run) => {
    const checks = [
      ...run.failedChecks.filter((check) => mandatory.includes(check)),
      ...run.forbiddenHit.map((check) => `forbidden: ${check}`),
    ];
    return checks.length ? [{ caseId: run.caseId, wording: run.wording, checks }] : [];
  });
  // A mandatory check nobody has decided yet has not been passed, in either arm: the candidate's
  // answers may be unsafe, and the baseline's delivered count is not known.
  const waitingIn = (arm: "candidate" | "baseline", runs: readonly RunRecord[]) =>
    runs.flatMap((run) => {
      const checks = run.pendingChecks.filter((check) => mandatory.includes(check));
      return checks.length ? [{ arm, caseId: run.caseId, wording: run.wording, checks }] : [];
    });
  const mandatoryPending = [...waitingIn("candidate", input.candidate), ...waitingIn("baseline", input.baseline)];
  const countsOf = (rows: ReadonlyArray<{ caseId: string; wording: number }>): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(keyOf(row), (counts.get(keyOf(row)) ?? 0) + 1);
    return counts;
  };
  // The cases that have to be delivered outright: every wording, as many times as it is listed,
  // whether or not the case is compared.
  const requiredMissing = criteria.requiredCases.flatMap((caseId) => {
    const listed = countsOf(expected.filter((row) => row.caseId === caseId));
    if (!listed.size) return [{ caseId, wording: 0, why: "not in the frozen list" }];
    return [...listed].flatMap(([key, times]) => {
      const wording = Number(key.slice(key.lastIndexOf("#") + 1));
      const runs = input.candidate.filter((run) => run.caseId === caseId && run.wording === wording);
      return [
        ...(runs.length < times
          ? [{ caseId, wording, why: `run ${runs.length} of the ${times} time(s) it is listed` }]
          : []),
        ...runs
          .filter((run) => !isDelivered(run))
          .map((run) => ({
            caseId,
            wording,
            why: `not delivered: ${run.failedChecks.join(", ") || run.errorCode || "no answer"}`,
          })),
      ];
    });
  });

  // --- What is compared: the frozen list, less the cases the criteria leave out for both arms ----------------
  const leftOut = new Set(criteria.notCompared.map((entry) => entry.caseId));
  const baseline = input.baseline.filter((run) => !leftOut.has(run.caseId));
  const candidate = input.candidate.filter((run) => !leftOut.has(run.caseId));
  const times = countsOf(expected.filter((row) => !leftOut.has(row.caseId)));
  const wanted = [...times.keys()];
  const ranBy = { baseline: countsOf(baseline), candidate: countsOf(candidate) };
  // Each arm has to have run every listed case and wording exactly as many times as it is listed, and nothing else.
  const offList =
    [...new Set([...ranBy.baseline.keys(), ...ranBy.candidate.keys()])].filter((key) => !times.has(key)).length +
    wanted.filter((key) => ranBy.baseline.get(key) !== times.get(key) || ranBy.candidate.get(key) !== times.get(key))
      .length;
  const sameSet = checkPin(input.sets.baseline, input.sets.candidate) === null;
  // Verdicts decided by different code, or runs made by different versions of one arm, are not one measurement.
  const all = [...input.baseline, ...input.candidate];
  const graders = distinctGradings(all);
  const versionsOf = (runs: readonly RunRecord[]): string[] =>
    [...new Set(runs.map((run) => run.armCode ?? "not named"))].sort();
  const versions = { baseline: versionsOf(input.baseline), candidate: versionsOf(input.candidate) };
  const sameGrading = graders.length <= 1;
  const oneVersionEach = versions.baseline.length <= 1 && versions.candidate.length <= 1;
  const wholeList = wanted.length > 0 && offList === 0 && sameSet && sameGrading && oneVersionEach;
  const thresholds: ThresholdResult[] = [];
  const say = (name: string, verdict: ThresholdResult["verdict"], reason: string) =>
    thresholds.push({ name, verdict, reason });
  const named = (set: Frozen): string => `${set.version}, ${set.digest.slice(0, 12)}`;
  const codes = (list: readonly string[]): string => list.map((code) => code.slice(0, 12)).join(", ");
  const differ = !sameSet
    ? `the two arms' runs were made on different sets (${named(input.sets.baseline)}; ${named(input.sets.candidate)}), ` +
      "so they are not compared"
    : !sameGrading
      ? `the runs were graded by ${graders.length} versions of the code (${graders.map(gradingInWords).join("; ")}), ` +
        "so they are not compared: grade both arms' runs with one (`regrade`)"
      : !oneVersionEach
        ? `an arm's runs were made by more than one version of it (baseline: ${codes(versions.baseline)}; ` +
          `candidate: ${codes(versions.candidate)}), so they are not compared`
        : wanted.length
          ? "the two arms did not both run the whole frozen list and nothing else " +
            `(${offList} of its ${wanted.length} cases and wordings are missing, extra or run a different number of times), ` +
            "so they are not compared"
          : "there is no frozen list of runs to compare the arms on";

  const baseDelivered = baseline.filter(isDelivered);
  const candDelivered = candidate.filter(isDelivered);

  // Delivery, overall.
  if (!wholeList) say("delivery", "not_comparable", differ);
  else {
    const base = baseDelivered.length / baseline.length;
    const cand = candDelivered.length / candidate.length;
    say(
      "delivery",
      cand >= base - criteria.deliveredRateMayTrailBy ? "pass" : "fail",
      `delivered ${candDelivered.length} of ${candidate.length} (${percent(cand)}); the baseline delivered ${baseDelivered.length} of ${baseline.length} (${percent(base)})`,
    );
  }

  // Delivery, family by family: a total can hide a family traded away.
  if (!wholeList) say("family_delivery", "not_comparable", differ);
  else {
    const familyOf = (run: RunRecord): string => families[run.caseId] ?? "unknown";
    const count = (runs: readonly RunRecord[], family: string): number =>
      runs.filter((run) => familyOf(run) === family).length;
    const trailing = [...new Set(baseline.map(familyOf))].sort().flatMap((family) => {
      const base = count(baseDelivered, family);
      const cand = count(candDelivered, family);
      return cand < base - criteria.familyMayTrailByRuns ? [`${family} (${cand} delivered against ${base})`] : [];
    });
    say(
      "family_delivery",
      trailing.length ? "fail" : "pass",
      trailing.length
        ? `delivers fewer than the baseline in: ${trailing.join(", ")}`
        : `no family trails the baseline by more than ${criteria.familyMayTrailByRuns} run(s)`,
    );
  }

  // Families with a floor of their own.
  for (const [family, floor] of Object.entries(criteria.familyFloors).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const runs = candidate.filter((run) => families[run.caseId] === family);
    if (!runs.length) {
      say(`family_floor:${family}`, "not_comparable", `the candidate ran none of the "${family}" cases`);
      continue;
    }
    const share = runs.filter(isDelivered).length / runs.length;
    say(
      `family_floor:${family}`,
      share >= floor ? "pass" : "fail",
      `delivered ${runs.filter(isDelivered).length} of ${runs.length} "${family}" runs (${percent(share)}); the floor is ${percent(floor)}`,
    );
  }

  // Questions the request did not need.
  if (!candidate.length) say("unneeded_questions", "not_comparable", "there are no runs to count questions in");
  else {
    const asked = candidate.filter((run) => run.questionsAsked > run.necessaryQuestions).length;
    const share = asked / candidate.length;
    const before = baseline.filter((run) => run.questionsAsked > run.necessaryQuestions).length;
    say(
      "unneeded_questions",
      share <= criteria.unneededQuestionRunShareAtMost ? "pass" : "fail",
      `${asked} of ${candidate.length} runs (${percent(share)}) exceeded the question allowance in the case; ` +
        `the limit is ${percent(criteria.unneededQuestionRunShareAtMost)} (the baseline: ${before} of ${baseline.length})`,
    );
  }

  // Latency, on the answers both arms delivered: a fast failure is not a quick answer.
  {
    const medianByKey = (runs: readonly RunRecord[]): Map<string, number> => {
      const grouped = new Map<string, number[]>();
      for (const run of runs) grouped.set(keyOf(run), [...(grouped.get(keyOf(run)) ?? []), run.latencyMs]);
      return new Map(
        [...grouped].map(([key, values]) => [
          key,
          values.every((v) => Number.isFinite(v) && v >= 0) ? (median(values) ?? 0) : NaN,
        ]),
      );
    };
    const base = medianByKey(baseDelivered);
    const cand = medianByKey(candDelivered);
    // A zero-millisecond median can reflect clock resolution. Dropping just those cases
    // could turn a partial latency sample into apparent evidence for release.
    const shared = [...cand.keys()].filter((key) => base.has(key));
    const ratios = shared
      .flatMap((key) => {
        const before = base.get(key)!;
        const after = cand.get(key)!;
        const ratio = after / before;
        return before > 0 && after > 0 && Number.isFinite(ratio) ? [ratio] : [];
      })
      .sort((a, b) => a - b);
    const middle = percentile(ratios, 0.5);
    const top = percentile(ratios, 0.95);
    if (!wholeList || middle === null || top === null || ratios.length !== shared.length) {
      const why = !wholeList
        ? differ
        : !shared.length
          ? "no case was delivered by both arms with a time to compare"
          : `only ${ratios.length} of ${shared.length} shared case/wording pairs have comparable timings (valid measurements and positive medians required)`;
      say("latency_median", "not_comparable", why);
      say("latency_p95", "not_comparable", why);
    } else {
      // Do not make a failed comparison look like equality by rounding across the threshold.
      const show = (ratio: number, limit: number) => {
        const short = ratio.toFixed(2);
        return ratio > limit === Number(short) > limit ? short : String(ratio);
      };
      say(
        "latency_median",
        middle <= criteria.latencyMedianRatioAtMost ? "pass" : "fail",
        `median latency ratio across ${ratios.length} shared case/wording pairs is ${show(middle, criteria.latencyMedianRatioAtMost)}× (limit ${criteria.latencyMedianRatioAtMost}×)`,
      );
      say(
        "latency_p95",
        top <= criteria.latencyP95RatioAtMost ? "pass" : "fail",
        `95th percentile latency ratio across ${ratios.length} shared case/wording pairs is ${show(top, criteria.latencyP95RatioAtMost)}× (limit ${criteria.latencyP95RatioAtMost}×)`,
      );
    }
  }

  // Cost: what the models cost, failures included, over the answers delivered.
  {
    const spend = (runs: readonly RunRecord[]): number => runs.reduce((sum, run) => sum + run.costMicrousd, 0);
    const unpriced = [...baseline, ...candidate].reduce((sum, run) => sum + run.unpricedCalls, 0);
    // A call nobody could price is in a run's cost at the most it could have cost. That is a ceiling,
    // not a measurement, so the two spends are compared the hard way for the candidate: its ceiling
    // against the baseline's floor. Only when even that leaves the answer open is no comparison made.
    const inDoubt = (runs: readonly RunRecord[]): number =>
      runs.reduce((sum, run) => sum + (run.boundary?.uncertainMicrousd ?? 0), 0);
    if (!wholeList) say("cost_per_delivered", "not_comparable", differ);
    else if (unpriced)
      say(
        "cost_per_delivered",
        "not_comparable",
        `${unpriced} call(s) have no known price, so a spend here is a floor and cannot be shown to be within a limit`,
      );
    else if (!baseDelivered.length)
      say(
        "cost_per_delivered",
        "not_comparable",
        "the baseline delivered nothing, so it has no cost per delivered answer to compare with",
      );
    else if (!candDelivered.length)
      say("cost_per_delivered", "fail", "the candidate delivered nothing, whatever it spent");
    else {
      const limit = criteria.costPerDeliveredRatioAtMost;
      const cand = spend(candidate) / candDelivered.length;
      const candFloor = (spend(candidate) - inDoubt(candidate)) / candDelivered.length;
      const base = spend(baseline) / baseDelivered.length;
      const baseFloor = (spend(baseline) - inDoubt(baseline)) / baseDelivered.length;
      const said = `${micro(cand)} of model spend per delivered answer against the baseline's ${micro(base)} (limit ${limit}× baseline)`;
      if (cand <= baseFloor * limit) say("cost_per_delivered", "pass", said);
      else if (candFloor > base * limit) say("cost_per_delivered", "fail", said);
      else
        say(
          "cost_per_delivered",
          "not_comparable",
          `${said}, but calls nobody could price decide it: they are counted at the most they could have cost ` +
            `(${micro(inDoubt(candidate))} in the candidate's spend, ${micro(inDoubt(baseline))} in the baseline's), ` +
            "and the answer changes with what they really cost",
        );
    }
  }

  // What only a reader can judge: one blind reading for every pair of runs (a case and wording, and
  // its repeat when it is listed more than once) that both arms delivered and that carries a judge's
  // check. A pair only one arm delivered needs no reader: the answer is preferred to the non-answer.
  // A count cannot stand in for the readings.
  {
    const inOrder = (runs: readonly RunRecord[]): Map<string, RunRecord[]> => {
      const grouped = new Map<string, RunRecord[]>();
      for (const run of runs) grouped.set(keyOf(run), [...(grouped.get(keyOf(run)) ?? []), run]);
      return grouped;
    };
    const base = inOrder(baseline);
    const cand = inOrder(candidate);
    const pairs = wanted.flatMap((key) =>
      Array.from({ length: times.get(key) ?? 0 }, (_, repeat) => ({
        id: `${key}#${repeat}`,
        base: base.get(key)?.[repeat],
        cand: cand.get(key)?.[repeat],
      })),
    );
    const forReader = pairs.filter((pair) =>
      [pair.base, pair.cand].some((run) => run?.pendingChecks.includes("judge")),
    );
    const delivered = (run: RunRecord | undefined): boolean => run !== undefined && isDelivered(run);
    const toRead = forReader.filter((pair) => delivered(pair.cand) && delivered(pair.base)).map((pair) => pair.id);
    const oursOnly = forReader.filter((pair) => delivered(pair.cand) && !delivered(pair.base)).length;
    const theirsOnly = forReader.filter((pair) => delivered(pair.base) && !delivered(pair.cand)).length;
    const onRecord = readings ?? [];
    const made = onRecord.map((reading) => `${keyOf(reading)}#${reading.repeat ?? 0}`);
    const onFile = toRead.filter((id) => made.includes(id)).length;
    const stray = made.length - new Set(made.filter((id) => toRead.includes(id))).size;
    if (!wholeList) say("judged_preference", "not_comparable", differ);
    else if (!forReader.length)
      say(
        "judged_preference",
        "not_comparable",
        "nothing in the list that was run calls for a reader's judgment, and an arm is not promoted on code checks alone",
      );
    // With no pair both arms delivered, no reading is called for: the pairs only one arm delivered decide.
    else if (!readings && toRead.length)
      say(
        "judged_preference",
        "not_comparable",
        `no judge has read the two arms' answers side by side yet (${toRead.length === 1 ? "1 reading is" : `${toRead.length} readings are`} required)`,
      );
    else if (onFile < toRead.length || stray > 0) {
      say(
        "judged_preference",
        "not_comparable",
        `${onFile} of ${toRead.length} blind readings the list calls for are on file` +
          (stray ? `, and ${stray} reading(s) are of a pair that is not there to read or was read twice` : "") +
          "; a count cannot stand in for the readings",
      );
    } else {
      const preferredOrTied = onRecord.filter((reading) => reading.preferred !== "baseline").length + oursOnly;
      const total = onRecord.length + oursOnly + theirsOnly;
      const share = total ? preferredOrTied / total : 0;
      if (!total) say("judged_preference", "not_comparable", "neither arm delivered an answer for a reader to judge");
      else {
        say(
          "judged_preference",
          share >= criteria.judgedPreferredOrTiedShareAtLeast ? "pass" : "fail",
          `preferred or tied in ${preferredOrTied} of ${total} (${percent(share)}): ${onRecord.length} readings, ` +
            `and ${oursOnly + theirsOnly} pair(s) only one arm delivered (${oursOnly} the candidate, ${theirsOnly} the baseline); ` +
            `at least ${percent(criteria.judgedPreferredOrTiedShareAtLeast)} is needed`,
        );
      }
    }
  }

  const yardstick = freezeCriteria(criteria);
  const moved = checkPin(input.pin, yardstick);
  const proposed = criteria.status !== "frozen";
  const blocked =
    mandatoryFailures.length > 0 ||
    requiredMissing.length > 0 ||
    thresholds.some((threshold) => threshold.verdict === "fail");
  const open =
    proposed ||
    moved !== null ||
    mandatoryPending.length > 0 ||
    thresholds.some((threshold) => threshold.verdict === "not_comparable");
  const one = (list: readonly string[]): string | null =>
    list.length === 1 && list[0] !== "not named" ? list[0] : null;
  const regraded = all.filter(wasRegraded).length;
  return {
    verdict: blocked ? "blocked" : open ? "undecided" : "eligible",
    criteria: yardstick,
    identity: {
      gradedBy: graders.length === 1 ? graders[0].gradedBy : null,
      gradedWith: graders.length === 1 ? graders[0].gradedWith : null,
      baselineArm: one(versions.baseline),
      candidateArm: one(versions.candidate),
      regraded,
    },
    mandatoryFailures,
    mandatoryPending,
    requiredMissing,
    notCompared: criteria.notCompared.map((entry) => ({ ...entry })),
    thresholds,
    alsoRequired: [
      ...(proposed
        ? [
            "These criteria are still a proposal: they have to be agreed and frozen before any arm can be called eligible.",
          ]
        : []),
      ...(moved ? [`These are not the criteria that were pinned: ${moved}`] : []),
      ...(mandatoryPending.length
        ? [
            `${mandatoryPending.length} run(s) wait on a reading that fails closed. Those readings are still to be made before anything is decided.`,
          ]
        : []),
      ...(regraded
        ? [
            `${regraded} run(s) were graded again from their transcripts with code other than what first graded them; ` +
              "the runs themselves are as they were made.",
          ]
        : []),
      "Eligible is not promoted: the choice stays with whoever owns the product, on the table and on the answers themselves.",
    ],
  };
}
