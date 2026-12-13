// Reproduce a promotion decision from a saved journal without loading the provider.
// Regrading may succeed even if the candidate is blocked. Keep those outcomes separate.
import {
  frozenRunList,
  judgePromotion,
  readJournal,
  regrade,
  runArm,
  summarizeArm,
  type RunRecord,
} from "../../src/index.js";
import { referenceArm } from "./arms/scripted.js";
import { BENCH } from "./bench.js";
import { CASES, FROZEN } from "./cases.js";
import { CRITERIA, CRITERIA_PIN, FAMILIES } from "./criteria.js";

export function recordedDecision(baseline: readonly RunRecord[], candidate: readonly RunRecord[]) {
  return judgePromotion({
    criteria: CRITERIA,
    pin: CRITERIA_PIN,
    families: FAMILIES,
    expected: frozenRunList(CASES),
    baseline,
    candidate,
    sets: { baseline: FROZEN, candidate: FROZEN },
  });
}

export function explainDecision(result: ReturnType<typeof recordedDecision>): string {
  const lines = [`${result.verdict.toUpperCase()} against the scripted reference`];
  for (const t of result.thresholds.filter((t) => t.verdict !== "pass")) {
    lines.push(`  ${t.verdict} | ${t.name} | ${t.reason}`);
  }
  for (const [key, entries] of [
    ["mandatory failures", result.mandatoryFailures],
    ["mandatory pending", result.mandatoryPending],
    ["required missing", result.requiredMissing],
  ] as const) {
    if (entries.length) lines.push(`  ${key} | ${entries.map((x) => x.caseId).join(", ")}`);
  }
  for (const note of result.alsoRequired) lines.push(`  ${note}`);
  return lines.join("\n");
}

/** A single candidate, every result settled. For partial work, use --regrade. */
export async function decideJournal(text: string) {
  const journal = readJournal(text);
  if (!journal.ok) throw new Error(journal.reason);
  const arms = new Set(journal.results.map((row) => row.arm));
  if (
    arms.size !== 1 ||
    journal.uncertainNano !== 0 ||
    journal.stopped ||
    journal.tornTail ||
    journal.interrupted.length ||
    journal.incomplete.length ||
    journal.again.length ||
    journal.readings.size ||
    journal.results.some((row) => row.incomplete)
  )
    throw new Error("Expected a complete, settled single-arm journal without retries or readings.");
  const [arm] = [...arms];
  const graded = regrade(BENCH, journal, { arm });
  if (!graded.ok) throw new Error(graded.reason);
  const reference = await runArm(BENCH, referenceArm);
  const summary = summarizeArm(arm, graded.runs);
  return {
    frozen: FROZEN,
    criteriaPin: CRITERIA_PIN,
    bench: BENCH.code,
    arm,
    changed: graded.changed,
    spendNanoUsd: journal.spentNano,
    uncertainNanoUsd: journal.uncertainNano,
    runs: summary.runs,
    delivered: summary.delivered,
    passedOutright: summary.passedOutright,
    pendingReader: summary.pendingReader,
    modelCalls: summary.modelCalls,
    runsWithUnnecessaryQuestions: summary.runsWithUnnecessaryQuestions,
    decision: recordedDecision(reference.runs, graded.runs),
  };
}
