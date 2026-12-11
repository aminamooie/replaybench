// Running arms over a frozen set.
//
// Every wording of every case is its own run, against a fresh session of that case's world, scored by
// the case's checks. The run's record is built from what the world and the simulated person kept, not
// from the arm's account of itself: the questions it asked are the person's count, the tools it
// called and the refs it was handed are the world's. An arm that throws fails that run and the
// benchmark carries on; a world that breaks its own contract stops it.
//
// Every record names the code that graded it (`Bench.code`) and, when the arm names its own, the
// arm's code (`Arm.code`), so results made or graded by different code are never taken for each other.
//
// `runArm` makes free runs (scripted arms, a reference solver). `runStage` makes paid ones, and
// everything about money is decided there and not in a script:
//
//   before a run   it is started only when there is room for it under the cap, and named on the
//                  journal. A run there is plainly no room for is not started. For a run whose calls
//                  pass the boundary that is room for one call (or the caller's estimate), and no more:
//                  the cap is not held here, so a larger figure would only refuse runs that fit
//   during a run   every model call passes the boundary: the most it can cost is held against the cap
//                  and written to the journal before it is sent, so the cap is a limit and not an
//                  assumption. A call that could pass the cap is not sent, and the run it belonged to
//                  is written down as incomplete, never as a result. The cap is a limit, not a promise
//                  that the stage finishes: started again with more room, it makes that run again from
//                  its start, and what its earlier calls cost stays counted
//   not the model  a run ends as made only by its arm. Like one the cap cut short, a run whose call
//                  the boundary refused, and one whose latest model call the provider refused or never
//                  answered (a refused key, a spent credit, a rate limit, an outage, once the client
//                  has given up trying), is written down as incomplete. The stage stops there, since
//                  the runs after it would end the same way, and started again it makes that run again
//                  from its start; what its calls cost stays counted. A run whose arm threw on its own
//                  is the model's failure, and the stage carries on
//   after a run    what it cost is what the boundary counted on the wire, not what the arm says of
//                  itself. The result is on the journal before the next run is named, so a crash
//                  loses at most the run in flight
//   never twice    a run with a result on file is not made again. Neither is a run that started and
//                  has no result: a call of it may have been billed, and making it again is a
//                  decision. It is listed, and what it may have spent stays counted
//   when in doubt  the stage stops: a run that claims more model spend than passed the boundary, a
//                  call that cost more than was held for it, a journal that cannot be written
//
// An arm that only reports its own cost is run without a boundary. For it a stage can do no more than
// admit each run at the worst it could cost and count what it says: a call with no known price, a run
// that fell over, or a run that cost more than it was admitted at stops the stage, and a run that fell
// over is booked at its worst case. A stage that cannot be run as listed (an arm nobody wired, a case
// the set does not have) starts nothing at all. Nothing here calls a model: the arms do, and they are
// handed in.

import { BoundaryRefusal, type Boundary } from "./boundary.js";
import { scoreCase, type CheckRegistry } from "./checks.js";
import type { SpendGuard } from "./guard.js";
import { VERSION } from "./identity.js";
import {
  JournalError,
  resultLine,
  runKey,
  runLine,
  stillToRun,
  type JournalState,
  type RunIdentity,
} from "./journal.js";
import type { CaseLike, Frozen } from "./manifest.js";
import { summarizeArm, type ArmSummary, type RunRecord } from "./report.js";
import {
  deepFrozenCopy,
  openSession,
  WorldError,
  type BoundTools,
  type Fault,
  type Session,
  type ToolAnswer,
  type ToolCall,
  type ToolSet,
} from "./world.js";

export interface BenchCase extends CaseLike {
  /** The family a case belongs to, for comparisons family by family. */
  family?: string;
}

/** What a check decides from: the case, the wording that was run, the world, the arm's outcome, and
 * the world's own record of the run. */
export interface CheckContext<W, T extends ToolSet<W>, O> {
  case: BenchCase;
  request: string;
  wording: number;
  world: W;
  outcome: O;
  session: Session<W, T>;
  /** Questions the run put to the person, as the person counted them. */
  questionsAsked: number;
}

export interface Bench<W, T extends ToolSet<W>, O> {
  frozen: Frozen;
  /** The code that answers and grades: a digest of the files that hold the tools, the checks and the
   * wiring between them (`digestFiles`). Every record carries it, so a verdict always says which code
   * decided it. */
  code: string;
  cases: readonly BenchCase[];
  worlds: Readonly<Record<string, W>>;
  tools: T;
  checks: CheckRegistry<CheckContext<W, T, O>>;
  /** The outcome a run is scored on when its arm throws. */
  failedOutcome(error: unknown): O;
  /** Why an outcome is not one the checks can decide, or null: it carries a field no check reads, or a
   * value outside what its field may hold (free words where a name of the world belongs). A run whose
   * outcome has a problem fails (`outcome_shape`), whatever its checks say: words or figures nobody
   * checked are never passed along with the ones they did. */
  outcomeProblem?(outcome: O, world: W): string | null;
  /** The faults planted for a case. Left out: the world's own `faults`, when it has any. */
  faultsOf?(world: W, benchCase: BenchCase): readonly Fault[];
  /** The refs in a tool's answer. Left out: every string under a key named "ref". */
  refsOf?(tool: string, answer: ToolAnswer): string[];
}

/** The person a case is about. They answer a question from what the case says they would answer
 * (nothing, when it says nothing), and they keep the count: an arm cannot under-report its questions. */
export interface Person {
  ask(about: string, question: string): string | null;
  asked(): number;
}

export function createPerson(ifAsked: Readonly<Record<string, string>> = {}): Person {
  let count = 0;
  return {
    ask: (about: string) => {
      count += 1;
      return Object.hasOwn(ifAsked, about) ? ifAsked[about] : null;
    },
    asked: () => count,
  };
}

export interface ArmInput<W, T extends ToolSet<W>> {
  /** The whole case. An arm under test should read only `request`, and what the product itself would
   * know; the rest is there for reference solvers. */
  case: BenchCase;
  /** The wording being run. */
  request: string;
  wording: number;
  tools: BoundTools<W, T>;
  /** A question to the person, by what it is about ("location", "time"...). */
  ask(about: string, question: string): string | null;
}

export interface ArmResult<O> {
  outcome: O;
  /** What the arm says its model calls cost. A metered run counts the wire instead. */
  costMicrousd?: number;
  modelCalls?: number;
  /** Calls whose price the arm does not know. Any one makes the spend a floor. */
  unpricedCalls?: number;
  /** The gate or bound that stopped the run, when one did, so that it is not blamed on the model. */
  stoppedBy?: string;
  errorCode?: string;
  /** What the run did, as the arm kept it. It goes to the local journal and nowhere else. */
  trace?: unknown[];
}

export interface Arm<W, T extends ToolSet<W>, O> {
  readonly name: string;
  /** The arm's own code, prompts included, as a digest (`digestFiles`). Records and journals carry
   * it, so runs made by two versions of an arm are not taken for runs of one. */
  readonly code?: string;
  run(input: ArmInput<W, T>): Promise<ArmResult<O>>;
}

export interface RunMade<O> {
  record: RunRecord;
  outcome: O;
  /** The world's own record of the run. */
  toolLog: ToolCall[];
  trace?: unknown[];
}

/** The boundary's refusal behind an error, when a client wrapped it in an error of its own: an SDK
 * reports a refused call, or a refused renewal of its login, as a connection error with the refusal
 * as its cause. A run the boundary stopped is not the model's failure, however it is wrapped. */
function refusalBehind(error: unknown): BoundaryRefusal | null {
  // However deep the wrapping goes, the walk ends: only a cause an error holds as plain data is
  // followed, never one a getter makes up as it is read, and an error that leads back to itself is
  // read once.
  const seen = new Set<Error>();
  let at: unknown = error;
  while (at instanceof Error && !seen.has(at)) {
    if (at instanceof BoundaryRefusal) return at;
    seen.add(at);
    at = Object.getOwnPropertyDescriptor(at, "cause")?.value;
  }
  return null;
}

/** One wording of one case through an arm. */
export async function runOne<W, T extends ToolSet<W>, O>(
  bench: Bench<W, T, O>,
  arm: Arm<W, T, O>,
  benchCase: BenchCase,
  wording: number,
  options: { clock?: () => number } = {},
): Promise<RunMade<O>> {
  if (typeof bench.code !== "string" || !bench.code)
    throw new Error(
      "The bench does not name the code that grades it (`code`), so its verdicts could not say what decided them.",
    );
  const request = [benchCase.request, ...(benchCase.paraphrases ?? [])][wording];
  if (request === undefined) throw new Error(`The case "${benchCase.id}" has no wording ${wording}.`);
  if (benchCase.world === undefined || !Object.hasOwn(bench.worlds, benchCase.world))
    throw new Error(
      `The case "${benchCase.id}" runs in the world "${String(benchCase.world)}", which the bench does not have.`,
    );
  // A copy of the world nothing can change: a tool that tries fails loudly, and the next run is answered from the same world.
  const world = deepFrozenCopy(bench.worlds[benchCase.world]);
  const faults = bench.faultsOf
    ? bench.faultsOf(world, benchCase)
    : ((world as { faults?: readonly Fault[] }).faults ?? []);
  const session = openSession(world, bench.tools, { faults, ...(bench.refsOf ? { refsOf: bench.refsOf } : {}) });
  const person = createPerson(benchCase.ifAsked);
  const clock = options.clock ?? (() => performance.now());
  const started = clock();
  let result: ArmResult<O>;
  try {
    // The arm gets a copy nothing can change: it cannot rewrite what it is scored on.
    result = await arm.run({
      case: deepFrozenCopy(benchCase),
      request,
      wording,
      tools: session.tools,
      ask: person.ask,
    });
  } catch (error) {
    // A world that broke its contract, or a journal that could not be written, is not the arm's failure: it ends the benchmark.
    if (error instanceof WorldError || error instanceof JournalError) throw error;
    const refusal = refusalBehind(error);
    result = refusal
      ? {
          outcome: bench.failedOutcome(error),
          errorCode: `refused:${refusal.why}`,
          stoppedBy: refusal.why === "cap_reached" ? "spend_cap" : `boundary:${refusal.why}`,
        }
      : { outcome: bench.failedOutcome(error), errorCode: "arm_threw" };
  }
  const latencyMs = Math.max(0, Math.round(clock() - started));
  const score = scoreCase(
    benchCase,
    { case: benchCase, request, wording, world, outcome: result.outcome, session, questionsAsked: person.asked() },
    bench.checks,
  );
  // A run that ended in an error did not finish, whatever its fallback outcome happens to pass.
  const unfinished = result.errorCode !== undefined;
  // An outcome carrying what no check reads is not passed along with what they do.
  const misshapen = !unfinished && (bench.outcomeProblem?.(result.outcome, world) ?? null) !== null;
  const record: RunRecord = {
    caseId: benchCase.id,
    wording,
    gradedBy: bench.code,
    gradedWith: VERSION,
    ...(arm.code ? { armCode: arm.code } : {}),
    verdict: unfinished || misshapen ? "fail" : score.verdict,
    failedChecks: [
      ...score.failed.map((entry) => entry.check),
      ...(misshapen ? ["outcome_shape"] : []),
      ...(unfinished ? ["run_completed"] : []),
    ],
    pendingChecks: score.pending.map((entry) => entry.check),
    forbiddenHit: score.forbiddenHit.map((entry) => entry.check),
    necessaryQuestions: benchCase.necessaryQuestions ?? 0,
    questionsAsked: person.asked(),
    faultsPlanted: faults.length,
    faultsMet: session.faultsMet().length,
    costMicrousd: result.costMicrousd ?? 0,
    unpricedCalls: result.unpricedCalls ?? 0,
    latencyMs,
    modelCalls: result.modelCalls ?? 0,
    toolCalls: session.callsByTool(),
    ...(result.stoppedBy ? { stoppedBy: result.stoppedBy } : {}),
    ...(result.errorCode ? { errorCode: result.errorCode } : {}),
  };
  return {
    record,
    outcome: result.outcome,
    toolLog: [...session.log],
    ...(result.trace?.length ? { trace: result.trace } : {}),
  };
}

/** Every wording of every case through an arm, free of charge: for arms that call no paid model. */
export async function runArm<W, T extends ToolSet<W>, O>(
  bench: Bench<W, T, O>,
  arm: Arm<W, T, O>,
  options: { repeats?: number; clock?: () => number } = {},
): Promise<{
  arm: string;
  frozen: Frozen;
  code: { bench: string; arm: string | null };
  runs: RunRecord[];
  summary: ArmSummary;
}> {
  const runs: RunRecord[] = [];
  for (const benchCase of bench.cases) {
    for (const wording of [benchCase.request, ...(benchCase.paraphrases ?? [])].keys()) {
      for (let repeat = 0; repeat < (options.repeats ?? 1); repeat += 1)
        runs.push((await runOne(bench, arm, benchCase, wording, options)).record);
    }
  }
  return {
    arm: arm.name,
    frozen: bench.frozen,
    code: { bench: bench.code, arm: arm.code ?? null },
    runs,
    summary: summarizeArm(arm.name, runs),
  };
}

/** Every case and wording of a set, once: the run list two arms are compared on. */
export const frozenRunList = (cases: readonly CaseLike[]): Array<{ caseId: string; wording: number }> =>
  cases.flatMap((benchCase) =>
    [benchCase.request, ...(benchCase.paraphrases ?? [])].map((_, wording) => ({ caseId: benchCase.id, wording })),
  );

interface StageCommon<W, T extends ToolSet<W>, O> {
  bench: Bench<W, T, O>;
  /** The stage's runs, in the order they are to be made. */
  rows: readonly RunIdentity[];
  /** The arms, by the name the rows use. */
  arms: Readonly<Record<string, Arm<W, T, O>>>;
  guard: SpendGuard;
  /** What the journal held when the stage was started. */
  journal: JournalState;
  /** Writes one journal line. It has to be on disk when this returns; if it throws, the stage ends.
   * A run's result keeps its whole outcome and the world's record of it, so it can be graded again. */
  write: (line: string) => void;
  clock?: () => number;
}

/** A stage whose model calls pass the boundary: the cap is held call by call. */
export interface MeteredStage<W, T extends ToolSet<W>, O> extends StageCommon<W, T, O> {
  /** The boundary every model call of a paid run passes, with the same guard and the same journal. */
  boundary: Boundary;
  /** The room a run needs before it starts, in micro-dollars: an estimate, never a limit, since the
   * cap is held call by call. Left out: room for one call (`boundary.leastCallNano`). A larger estimate
   * starts fewer runs the cap would cut short, and refuses some that would have fit. */
  startEstimateMicrousd?(row: RunIdentity): number;
}

/** A stage of arms that report their own cost: each run is admitted at the worst it could cost. */
export interface UnmeteredStage<W, T extends ToolSet<W>, O> extends StageCommon<W, T, O> {
  boundary?: undefined;
  /** The most one run is allowed for, in micro-dollars: an assumption on the generous side, checked
   * against the cap before the run starts. A run that costs more is still counted in full, and stops
   * the stage; a run that falls over is booked at this. */
  worstCaseMicrousd(row: RunIdentity): number;
}

export type StageInput<W, T extends ToolSet<W>, O> = MeteredStage<W, T, O> | UnmeteredStage<W, T, O>;

export interface StageStop {
  reason:
    | "cap_reached"
    | "unpriced_spend"
    | "bound_exceeded"
    | "over_worst_case"
    | "accounting_mismatch"
    | "boundary_refused"
    | "call_failed"
    | "arm_not_wired"
    | "unknown_case"
    | "duplicate_row"
    | "other_code";
  detail: string;
  /** The run the stage stopped at. */
  at: string;
}

export interface StageResult {
  /** Runs made in this session, a run the cap cut short among them. */
  ran: number;
  alreadyDone: number;
  /** Runs of the stage still to make. */
  left: number;
  /** Runs that started in an earlier session and have no result. They are not made again here. */
  interrupted: string[];
  stopped?: StageStop;
}

const NANO_PER_MICRO = 1_000;
const dollars = (microusd: number): string => `USD ${(microusd / 1_000_000).toFixed(2)}`;

export async function runStage<W, T extends ToolSet<W>, O>(input: StageInput<W, T, O>): Promise<StageResult> {
  const { guard, bench } = input;
  const boundary = input.boundary;
  if (!boundary && typeof (input as UnmeteredStage<W, T, O>).worstCaseMicrousd !== "function")
    throw new TypeError(
      "A stage whose arms report their own cost needs the worst each run could cost (`worstCaseMicrousd`).",
    );
  const pending = stillToRun(input.rows, input.journal);
  const inStage = new Set(input.rows.map(runKey));
  const alreadyDone = input.rows.filter((row) => input.journal.done.has(runKey(row))).length;
  const interrupted = input.journal.interrupted.filter((key) => inStage.has(key));
  const byId = new Map(bench.cases.map((benchCase) => [benchCase.id, benchCase]));

  // Nothing is started unless every run of the stage can be made as listed.
  const listed = new Set<string>();
  for (const row of pending) {
    const refuse = (reason: StageStop["reason"], detail: string): StageResult => ({
      ran: 0,
      alreadyDone,
      left: pending.length,
      interrupted,
      stopped: { reason, detail, at: runKey(row) },
    });
    // A run listed twice would be paid for twice. Repeats of a case are rows with their own `repeat`.
    if (listed.has(runKey(row)))
      return refuse(
        "duplicate_row",
        `The stage lists the run ${runKey(row)} twice; a repeat is a row with its own \`repeat\`. Nothing was run.`,
      );
    listed.add(runKey(row));
    if (!Object.hasOwn(input.arms, row.arm))
      return refuse("arm_not_wired", `The stage lists runs for "${row.arm}", which is not wired. Nothing was run.`);
    const benchCase = byId.get(row.caseId);
    if (!benchCase)
      return refuse(
        "unknown_case",
        `The stage lists the case "${row.caseId}", which the frozen set does not have. Nothing was run.`,
      );
    if (!Number.isInteger(row.wording) || row.wording < 0 || row.wording > (benchCase.paraphrases ?? []).length)
      return refuse("unknown_case", `The case "${row.caseId}" has no wording ${row.wording}. Nothing was run.`);
  }

  // A journal holds the runs of one version of the code: results made or graded by other code are not
  // reused, and new ones are not put beside them, whether or not any run of the stage is left to make.
  const header = input.journal.header;
  if (header) {
    const otherCode = (detail: string): StageResult => ({
      ran: 0,
      alreadyDone,
      left: pending.length,
      interrupted,
      stopped: {
        reason: "other_code",
        detail: `${detail} Nothing was run.`,
        at: input.rows[0] ? runKey(input.rows[0]) : "",
      },
    });
    const short = (code: string | null | undefined): string => (code ? code.slice(0, 12) : "none named");
    if (header.code.bench !== bench.code)
      return otherCode(
        `This journal's runs were graded by other code (${short(header.code.bench)}; this bench is ${short(bench.code)}). ` +
          "Grade them again with this code (`regrade`), or start a new journal.",
      );
    for (const name of new Set(input.rows.map((row) => row.arm))) {
      if (!Object.hasOwn(input.arms, name)) continue;
      const armCode = input.arms[name].code ?? null;
      if (header.code.arm !== armCode)
        return otherCode(
          `This journal's runs were made by another version of the arm (${short(header.code.arm)}; "${name}" is ${short(armCode)}). ` +
            "Start a new journal for this version.",
        );
    }
    if ((header.code.replaybench ?? VERSION) !== VERSION)
      return otherCode(
        `This journal was written by replaybench ${String(header.code.replaybench)}; this is ${VERSION}.`,
      );
  }

  // The journal's state is kept current as the stage writes, so a second stage handed the same state
  // does not make a run again.
  const settle = (key: string, complete: boolean): void => {
    const { journal } = input;
    if (complete) {
      journal.done.add(key);
      journal.incomplete = journal.incomplete.filter((each) => each !== key);
    } else if (!journal.incomplete.includes(key)) {
      journal.incomplete.push(key);
    }
  };

  let ran = 0;
  let finished = 0;
  for (const row of pending) {
    const key = runKey(row);
    const stop = (reason: StageStop["reason"], detail: string): StageResult => ({
      ran,
      alreadyDone,
      left: pending.length - finished,
      interrupted,
      stopped: { reason, detail, at: key },
    });
    // A run another stage made since this state was read is not made again.
    if (input.journal.done.has(key)) {
      finished += 1;
      continue;
    }
    const benchCase = byId.get(row.caseId)!;
    const work = () =>
      runOne(bench, input.arms[row.arm], benchCase, row.wording, input.clock ? { clock: input.clock } : {});

    // --- An arm that reports its own cost -------------------------------------------------------------------
    if (!boundary) {
      const worst = (input as UnmeteredStage<W, T, O>).worstCaseMicrousd(row);
      const admission = guard.admit(worst, "worst_case");
      if (!admission.admitted) return stop(admission.reason, admission.detail);
      input.write(runLine(key, { metered: false, admittedNano: worst * NANO_PER_MICRO }));
      const made = await work();
      // A run that fell over may have been billed, and nobody knows for how much.
      const fellOver = made.record.errorCode !== undefined;
      const record: RunRecord = fellOver
        ? { ...made.record, costMicrousd: worst, unpricedCalls: Math.max(1, made.record.unpricedCalls) }
        : made.record;
      guard.settle({ costMicrousd: record.costMicrousd, unpricedCalls: record.unpricedCalls });
      input.write(resultLine(row, record, made.outcome, { trace: made.trace, toolLog: made.toolLog }));
      settle(key, true);
      ran += 1;
      finished += 1;
      if (record.costMicrousd > worst) {
        return stop(
          "over_worst_case",
          `This run says it cost ${dollars(record.costMicrousd)}, which is more than the ${dollars(worst)} it was admitted at: ` +
            "the assumption runs are admitted on is wrong. It cost more than the stage can vouch for, so nothing more is run.",
        );
      }
      if (guard.stopped)
        return stop(
          guard.stopped,
          "A call with no known price was made, or a run fell over, so the spend so far is only a floor. Nothing more is run until it is priced.",
        );
      continue;
    }

    // --- An arm whose calls pass the boundary ------------------------------------------------------------------
    // Started when there is room for one call, or for the caller's estimate: the cap itself is held call by call.
    const estimate = (input as MeteredStage<W, T, O>).startEstimateMicrousd?.(row);
    const room = estimate ?? Math.ceil(boundary.leastCallNano / NANO_PER_MICRO);
    const admission = guard.admit(room, "estimate");
    if (!admission.admitted)
      return stop(
        admission.reason,
        admission.reason === "cap_reached"
          ? `${admission.detail} ${estimate === undefined ? "That is the least one call is held at" : "That is the estimate this run is started on"}: ` +
              "nothing more is started. Start the stage again with a larger cap to go on; finished runs are not made again."
          : admission.detail,
      );
    const made = await boundary.run(key, work, room * NANO_PER_MICRO);
    // A run that returned with a call still out is summed up only once that call has settled.
    await boundary.quiet(key);
    const tally = boundary.tally(key);
    const counted = Math.ceil(tally.costNano / NANO_PER_MICRO);
    // The arm's own ledger can only know less than the wire (a failed call has no usage to price).
    // More means model spend that never passed the boundary: the larger figure is what is counted.
    const claimed = made.record.costMicrousd;
    const unseen = Math.max(0, claimed - counted);
    if (unseen > 0) guard.settle({ costMicrousd: unseen, unpricedCalls: 0 });
    // A run ends as made only by its arm. Not this one, if the cap cut it short, if it ended on a call
    // the boundary refused, or if the latest model call it sent was refused by the provider or never
    // answered: it is then on file as incomplete, to be made again from its start.
    const cutShort = tally.refusedForCap > 0;
    // The boundary's refusal, found behind what the arm threw, of a call the boundary counted as this run's.
    const refused =
      !cutShort && Object.keys(tally.refused).length > 0 && made.record.errorCode?.startsWith("refused:")
        ? made.record.errorCode
        : undefined;
    const unanswered = cutShort || refused ? null : tally.unanswered;
    const failedCall = unanswered ? `call_failed:${unanswered.status ?? "no_answer"}` : undefined;
    const incomplete = cutShort ? "cap_reached" : (refused ?? failedCall);
    const record: RunRecord = {
      ...made.record,
      costMicrousd: counted + unseen,
      // A call the boundary could not price is in the record, whatever the arm says of itself.
      unpricedCalls: Math.max(made.record.unpricedCalls, tally.unpriced),
      modelCalls: tally.calls,
      ...(unseen > 0 ? { beyondWireMicrousd: unseen } : {}),
      ...(cutShort ? { stoppedBy: "spend_cap" } : {}),
      // What the arm threw was the provider's doing; an arm that returned keeps its own record.
      ...(failedCall
        ? { stoppedBy: "provider", ...(made.record.errorCode !== undefined ? { errorCode: failedCall } : {}) }
        : {}),
      boundary: {
        calls: tally.calls,
        uncertainMicrousd: Math.ceil(tally.uncertainNano / NANO_PER_MICRO),
        refusedForCap: tally.refusedForCap,
        refused: tally.refused,
        truncated: tally.truncated,
      },
    };
    input.write(
      resultLine(row, record, made.outcome, {
        trace: made.trace,
        toolLog: made.toolLog,
        ...(incomplete ? { incomplete } : {}),
      }),
    );
    settle(key, incomplete === undefined);
    ran += 1;
    if (incomplete === undefined) finished += 1;
    if (unseen > 0) {
      return stop(
        "accounting_mismatch",
        `This run's own ledger says its model calls cost ${dollars(claimed)}; ${dollars(counted)} passed the boundary. ` +
          "Model spend the boundary did not see cannot be held to the cap, so nothing more is run.",
      );
    }
    if (cutShort) {
      return stop(
        "cap_reached",
        `The cap was reached during this run: ${tally.refusedForCap} of its model calls were not sent. ` +
          "It is on file as incomplete, not as a result, and is made again from its start once there is room; " +
          "what its calls cost so far stays counted.",
      );
    }
    if (guard.stopped)
      return stop(
        guard.stopped,
        guard.stopped === "unpriced_spend"
          ? "An answer used something the prices on record do not cover (another model, a region or a mode with no rate on record), " +
              "so the spend so far is only a floor. Nothing more is run until it is priced."
          : "A call cost more than the most that was held for it. Nothing more is run until the bound is put right.",
      );
    const again =
      "It is on file as incomplete, not as a result, and is made again from its start when the stage is started again; " +
      "what its calls cost so far stays counted.";
    if (refused) {
      const what = Object.keys(tally.refused).join(", ") || refused.slice("refused:".length);
      return stop(
        "boundary_refused",
        `The boundary refused a call of this run (${what}), and the run ended there. ${again} ` +
          "Nothing more is run: the runs after it would be refused the same way.",
      );
    }
    if (unanswered) {
      const said = [unanswered.type, unanswered.message].filter(Boolean).join(": ");
      return stop(
        "call_failed",
        (unanswered.status === undefined
          ? `No readable answer came back for this run's latest model call${said ? ` (${said})` : ""}.`
          : `The provider answered this run's latest model call with ${unanswered.status}${said ? ` ${said}` : ""}.`) +
          ` That is not the model's failure. ${again} ` +
          "Nothing more is run now: a refused key, a spent credit, a rate limit, an outage or a request the provider " +
          "won't take would end the runs after it too.",
      );
    }
  }
  return { ran, alreadyDone, left: 0, interrupted };
}
