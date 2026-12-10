// Grading recorded runs again, with today's checks.
//
// A paid run's journal keeps each run's whole outcome and the world's own record of every tool call
// it made. Worlds are deterministic, so those calls can be made again against the world: when every
// one gets the answer that was recorded, the transcript is the run the journal says it was, and the
// bench's checks can grade it again without anyone paying for it again. A call the world now answers
// differently means the world or its tools changed. The transcript then belongs to another world, and
// it is not graded again: the run has to be made again.
//
// Every record graded this way is marked (`regradedFrom`, the code that graded it first), so a table
// can never pass a regrade off as the grading the run got when it was made.

import { scoreCase } from "./checks.js";
import type { JournalState } from "./journal.js";
import type { RunRecord } from "./report.js";
import type { Bench } from "./runner.js";
import { sameData } from "./stable.js";
import { openSession, WorldError, type Fault, type ToolSet } from "./world.js";

export type Regraded =
  | {
      ok: true;
      /** Every finished run on file (of one arm, when it is named), graded by the bench's code. */
      runs: RunRecord[];
      /** How many of them have a verdict, or a list of failed or pending checks, other than the one on file. */
      changed: number;
    }
  | { ok: false; reason: string };

/** Grades the finished runs of a journal again with the bench's checks, after making every recorded
 * tool call again against the world and finding the recorded answer. A journal from another set, or a
 * transcript the world no longer answers the same way, is refused whole: nothing is graded. */
export function regrade<W, T extends ToolSet<W>, O>(
  bench: Bench<W, T, O>,
  journal: JournalState,
  options: { arm?: string } = {},
): Regraded {
  const refuse = (reason: string): Regraded => ({ ok: false, reason });
  if (!journal.header) return refuse("The journal has no header, so the set its runs were made on is not known.");
  if (!sameData(journal.header.set, bench.frozen))
    return refuse(
      `The journal's runs were made on another set (${journal.header.set.version}, ${String(journal.header.set.digest).slice(0, 12)}); ` +
        `this bench is ${bench.frozen.version}, ${bench.frozen.digest.slice(0, 12)}. A transcript is graded again only against its own set.`,
    );
  const byId = new Map(bench.cases.map((benchCase) => [benchCase.id, benchCase]));
  const runs: RunRecord[] = [];
  let changed = 0;
  for (const entry of journal.results) {
    if (entry.incomplete || (options.arm !== undefined && entry.arm !== options.arm)) continue;
    const benchCase = byId.get(entry.caseId);
    const request = benchCase ? [benchCase.request, ...(benchCase.paraphrases ?? [])][entry.wording] : undefined;
    if (
      !benchCase ||
      request === undefined ||
      benchCase.world === undefined ||
      !Object.hasOwn(bench.worlds, benchCase.world)
    )
      return refuse(`The run ${entry.key} is of a case or wording this bench cannot make again.`);
    const world = bench.worlds[benchCase.world];
    const faults = bench.faultsOf
      ? bench.faultsOf(world, benchCase)
      : ((world as { faults?: readonly Fault[] }).faults ?? []);
    const session = openSession(world, bench.tools, { faults, ...(bench.refsOf ? { refsOf: bench.refsOf } : {}) });
    const calls = session.tools as unknown as Record<string, (asked: unknown) => unknown>;
    const log = Array.isArray(entry.toolLog) ? entry.toolLog : [];
    for (const [index, recorded] of log.entries()) {
      const tool = (recorded as { tool?: unknown } | null)?.tool;
      if (typeof tool !== "string" || !Object.hasOwn(bench.tools, tool))
        return refuse(`The run ${entry.key}, call ${index + 1}, names a tool this bench does not have.`);
      try {
        calls[tool]((recorded as { asked?: unknown }).asked);
      } catch (error) {
        if (error instanceof WorldError) return refuse(`The run ${entry.key}, call ${index + 1}: ${error.message}`);
        throw error;
      }
      // What the world did: the call, and its answer or the fault that answered instead. Which refs an
      // answer handed out is the bench's reading of it (`refsOf`), so it is read afresh, like a check.
      const did = (call: unknown) => {
        const { tool: name, status, asked, answer, fault } = (call ?? {}) as Record<string, unknown>;
        return { name, status, asked, answer, fault };
      };
      if (!sameData(did(session.log[index]), did(recorded)))
        return refuse(
          `The run ${entry.key}, call ${index + 1} (${tool}): the world answers differently from the record. ` +
            "The transcript was made against another world or other tools, so it is not graded again; the run has to be made again.",
        );
    }
    const before = entry.record;
    const score = scoreCase(
      benchCase,
      {
        case: benchCase,
        request,
        wording: entry.wording,
        world,
        outcome: entry.answer as O,
        session,
        questionsAsked: before.questionsAsked,
      },
      bench.checks,
    );
    // A run that ended in an error did not finish, whatever its fallback outcome passes now.
    const unfinished = before.errorCode !== undefined;
    const misshapen = !unfinished && (bench.outcomeProblem?.(entry.answer as O) ?? null) !== null;
    const whole = journal.runs.get(entry.key)?.costNano;
    const record: RunRecord = {
      ...before,
      gradedBy: bench.code,
      regradedFrom: before.regradedFrom ?? before.gradedBy,
      verdict: unfinished || misshapen ? "fail" : score.verdict,
      failedChecks: [
        ...score.failed.map((result) => result.check),
        ...(misshapen ? ["outcome_shape"] : []),
        ...(unfinished ? ["run_completed"] : []),
      ],
      pendingChecks: score.pending.map((result) => result.check),
      forbiddenHit: score.forbiddenHit.map((result) => result.check),
      // What every attempt of the run spent, as `finishedRecords` counts it.
      ...(whole === undefined ? {} : { costMicrousd: Math.max(before.costMicrousd, Math.ceil(whole / 1_000)) }),
    };
    const same = (a: RunRecord, b: RunRecord): boolean =>
      a.verdict === b.verdict &&
      sameData(a.failedChecks, b.failedChecks) &&
      sameData(a.pendingChecks, b.pendingChecks) &&
      sameData(a.forbiddenHit, b.forbiddenHit);
    if (!same(record, before)) changed += 1;
    runs.push(record);
  }
  return { ok: true, runs, changed };
}
