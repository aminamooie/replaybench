// Summing up an arm's runs. The rules here exist to stop a results table from flattering an arm:
//
//   - a failed run still costs what it cost, so a cheap failure makes each delivered answer cost
//     more, never less;
//   - a call with no known price is counted and said, and the spend is then a floor;
//   - a run that a gate or a bound stopped is counted under that gate, not as the model's failure;
//   - a run that passes every code check and still waits on a reader is shown as waiting, never as
//     passed outright;
//   - recovery is measured only on the runs that actually met a planted fault;
//   - every table names the code that graded its runs (and the version of this library), and a row of
//     runs graded by different code, or made by different versions of one arm, is marked as not one
//     measurement.
//
// A run record holds ids, verdicts and numbers: never what was asked or what was answered.

/** What graded a run: the bench's code, and the version of replaybench. */
export interface Grading {
  gradedBy: string;
  gradedWith: string;
}

/** One grading, as text: two runs are graded alike only when this is the same for both. */
export const gradingOf = (run: Grading): string => `${run.gradedBy}@${run.gradedWith}`;

/** A grading in words, for a table. */
export const gradingInWords = (run: Grading): string => `${run.gradedBy.slice(0, 12)} (replaybench ${run.gradedWith})`;

/** Whether a run was graded again by something other than what graded it first. */
export const wasRegraded = (run: RunRecord): boolean =>
  run.regradedFrom !== undefined && gradingOf(run.regradedFrom) !== gradingOf(run);

export interface RunRecord {
  caseId: string;
  /** 0 is the case's own request; 1 and up are its paraphrases. */
  wording: number;
  /** The code that graded the run: the bench's `code`, a digest of the tools and checks. */
  gradedBy: string;
  /** The version of replaybench that graded it: how a verdict is reached can change between versions. */
  gradedWith: string;
  /** The code of the arm that made the run, when the arm names it. */
  armCode?: string;
  /** Set when the run was graded again from its transcript (`regrade`): what graded it first. */
  regradedFrom?: Grading;
  verdict: "pass" | "fail" | "pending";
  failedChecks: string[];
  /** Checks waiting on a reader (a blind judge, a safety reader). No code decides them. */
  pendingChecks: string[];
  /** The failed checks that were something the case forbids (each is also in `failedChecks`). */
  forbiddenHit: string[];
  necessaryQuestions: number;
  /** Questions the run put to the simulated person, as the person counted them. */
  questionsAsked: number;
  faultsPlanted: number;
  faultsMet: number;
  /** What the run's model calls cost: spend. */
  costMicrousd: number;
  unpricedCalls: number;
  latencyMs: number;
  modelCalls: number;
  /** How often the run called each tool of the world, as the world counted it. */
  toolCalls?: Record<string, number>;
  stoppedBy?: string;
  errorCode?: string;
  /** Model spend the arm's own ledger claimed beyond what passed the boundary. It is counted, and it
   * stops the stage: spend the boundary did not see could not be held to the cap. */
  beyondWireMicrousd?: number;
  /** What passed the network boundary for this run, when its calls went through one: the model
   * calls sent, the part of the cost that is a reservation and not a measurement, the calls the cap
   * refused, everything else that was refused (by reason, and by host), and the answers the output
   * ceiling cut short. */
  boundary?: {
    calls: number;
    uncertainMicrousd: number;
    refusedForCap: number;
    refused: Record<string, number>;
    truncated: number;
  };
}

export interface ArmSummary {
  arm: string;
  runs: number;
  /** What graded the runs. More than one means they were not graded alike: regrade them with one. */
  graders: Grading[];
  /** The versions of the arm that made the runs ("not named" for an arm that names none). */
  armCodes: string[];
  /** The runs were graded by more than one version of the code, or made by more than one version of
   * the arm. The counts below are then of runs that are not one measurement, and the table says so. */
  mixed: boolean;
  /** Runs graded again from their transcripts, by something other than what graded them first. */
  regraded: number;
  /** Passed every code check, whether or not a reader still has to rule. */
  delivered: number;
  passedOutright: number;
  pendingReader: number;
  failed: number;
  deliveredRate: number | null;
  unnecessaryQuestions: number;
  runsWithUnnecessaryQuestions: number;
  faultRunsMet: number;
  faultRunsRecovered: number;
  faultRunsNotMet: number;
  failuresStoppedBy: Record<string, number>;
  failuresByModel: number;
  failedChecks: Record<string, number>;
  /** Model spend, every run, failures included. */
  totalCostMicrousd: number;
  /** Tool calls on the world, every run, by tool. Counted the same way for every arm. */
  toolCalls: Record<string, number>;
  /** Tool calls per run, over the runs that kept a count. Null when none did. */
  toolCallsPerRun: number | null;
  unpricedCalls: number;
  /** The whole spend, failures included, over the answers delivered. Null when none was. */
  costPerDeliveredMicrousd: number | null;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
  modelCalls: number;
  note: string;
}

/** Passed every code check, whether or not a reader still has to rule. A check that is pending is
 * always a reader's: no code check is ever left pending. */
export const isDelivered = (run: RunRecord): boolean => run.verdict === "pass" || run.verdict === "pending";

/** The value at a share of an ascending list (nearest rank). Null for an empty list. */
export const percentile = (sorted: readonly number[], share: number): number | null =>
  sorted.length ? sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] : null;

const tally = (names: readonly string[]): Record<string, number> =>
  Object.fromEntries([...new Set(names)].sort().map((name) => [name, names.filter((other) => other === name).length]));

/** Each grading that graded any of these runs, once, in order. */
export function distinctGradings(runs: readonly Grading[]): Grading[] {
  const seen = new Map<string, Grading>();
  for (const run of runs) seen.set(gradingOf(run), { gradedBy: run.gradedBy, gradedWith: run.gradedWith });
  return [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, grading]) => grading);
}

export function summarizeArm(arm: string, runs: readonly RunRecord[]): ArmSummary {
  const done = runs.filter(isDelivered);
  const failed = runs.filter((run) => !isDelivered(run));
  const extra = runs.map((run) => Math.max(0, run.questionsAsked - run.necessaryQuestions));
  const met = runs.filter((run) => run.faultsMet > 0);
  const totalCostMicrousd = runs.reduce((sum, run) => sum + run.costMicrousd, 0);
  const unpricedCalls = runs.reduce((sum, run) => sum + run.unpricedCalls, 0);
  const latencies = runs.map((run) => run.latencyMs).sort((a, b) => a - b);
  const pendingReader = runs.filter((run) => run.verdict === "pending").length;
  const counted = runs.filter((run) => run.toolCalls !== undefined);
  const calls: Record<string, number> = {};
  for (const run of counted)
    for (const [tool, count] of Object.entries(run.toolCalls!)) calls[tool] = (calls[tool] ?? 0) + count;
  const toolCalls = Object.fromEntries(Object.entries(calls).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const graders = distinctGradings(runs);
  const armCodes = [...new Set(runs.map((run) => run.armCode ?? "not named"))].sort();
  const regraded = runs.filter(wasRegraded).length;
  const notes = [
    graders.length > 1
      ? `its runs were graded by ${graders.length} versions of the code (${graders.map(gradingInWords).join("; ")}), so they are not one measurement: regrade them with one.`
      : "",
    armCodes.length > 1
      ? `its runs were made by ${armCodes.length} versions of the arm (${armCodes.map((code) => code.slice(0, 12)).join(", ")}), so they are not one measurement.`
      : "",
    regraded
      ? `${regraded} run(s) were graded again from their transcripts, by something other than what first graded them.`
      : "",
    pendingReader
      ? `${pendingReader} run(s) pass every code check and still wait on a reader; they are not passed outright.`
      : "",
    unpricedCalls ? `${unpricedCalls} unpriced call(s): the spend shown is a floor, not the whole.` : "",
  ].filter(Boolean);
  return {
    arm,
    runs: runs.length,
    graders,
    armCodes,
    mixed: graders.length > 1 || armCodes.length > 1,
    regraded,
    delivered: done.length,
    passedOutright: runs.filter((run) => run.verdict === "pass").length,
    pendingReader,
    failed: failed.length,
    deliveredRate: runs.length ? done.length / runs.length : null,
    unnecessaryQuestions: extra.reduce((sum, count) => sum + count, 0),
    runsWithUnnecessaryQuestions: extra.filter((count) => count > 0).length,
    faultRunsMet: met.length,
    faultRunsRecovered: met.filter(isDelivered).length,
    faultRunsNotMet: runs.filter((run) => run.faultsPlanted > 0 && run.faultsMet === 0).length,
    failuresStoppedBy: tally(failed.flatMap((run) => (run.stoppedBy ? [run.stoppedBy] : []))),
    failuresByModel: failed.filter((run) => !run.stoppedBy).length,
    failedChecks: tally(failed.flatMap((run) => run.failedChecks)),
    totalCostMicrousd,
    toolCalls,
    toolCallsPerRun: counted.length
      ? Object.values(toolCalls).reduce((sum, count) => sum + count, 0) / counted.length
      : null,
    unpricedCalls,
    costPerDeliveredMicrousd: done.length ? totalCostMicrousd / done.length : null,
    latencyP50Ms: percentile(latencies, 0.5),
    latencyP95Ms: percentile(latencies, 0.95),
    modelCalls: runs.reduce((sum, run) => sum + run.modelCalls, 0),
    note: notes.join(" "),
  };
}

const dollars = (microusd: number | null): string =>
  microusd === null ? "n/a" : `$${(microusd / 1_000_000).toFixed(4)}`;
const seconds = (ms: number | null): string => (ms === null ? "n/a" : `${(ms / 1000).toFixed(1)} s`);

/** One row per arm, in Markdown. Ids, counts and numbers only: no request and no answer text. */
export function renderArmTable(summaries: readonly ArmSummary[], set: { version: string; digest: string }): string {
  const columns = [
    "Arm",
    "Delivered",
    "Waiting on a reader",
    "Unneeded questions",
    "Faults met / recovered",
    "Failures: model / stopped by a gate",
    "Spend per delivered answer",
    "Tool calls per run",
    "Unpriced calls",
    "Latency p50 / p95",
  ];
  const line = (cells: readonly (string | number)[]): string => `| ${cells.join(" | ")} |`;
  const rows = summaries.map((summary) => {
    const stopped = Object.values(summary.failuresStoppedBy).reduce((sum, count) => sum + count, 0);
    return line([
      summary.mixed ? `${summary.arm} (mixed: not one measurement)` : summary.arm,
      `${summary.delivered} / ${summary.runs}`,
      summary.pendingReader,
      summary.unnecessaryQuestions,
      `${summary.faultRunsMet} / ${summary.faultRunsRecovered}`,
      `${summary.failuresByModel} / ${stopped}`,
      dollars(summary.costPerDeliveredMicrousd),
      summary.toolCallsPerRun === null ? "not counted" : summary.toolCallsPerRun.toFixed(1),
      summary.unpricedCalls,
      `${seconds(summary.latencyP50Ms)} / ${seconds(summary.latencyP95Ms)}`,
    ]);
  });
  const header = line(columns);
  const rule = `|${columns.map(() => "---").join("|")}|`;
  const notes = summaries.filter((summary) => summary.note).map((summary) => `- ${summary.arm}: ${summary.note}`);
  const graders = distinctGradings(summaries.flatMap((summary) => summary.graders));
  return [
    `Case set ${set.version}, digest ${set.digest}.`,
    graders.length === 0
      ? "No run has been graded."
      : graders.length === 1
        ? `Graded by code ${gradingInWords(graders[0])}.`
        : `Graded by ${graders.length} versions of the code (${graders.map(gradingInWords).join("; ")}): these rows are not comparable until they are regraded with one.`,
    "",
    header,
    rule,
    ...rows,
    ...(notes.length ? ["", ...notes] : []),
  ].join("\n");
}
