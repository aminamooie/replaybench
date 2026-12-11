// A plain harness, for comparison only: what a competent engineer might write in an afternoon for this
// example, without replaybench's guarantees. `faults.ts` runs it beside replaybench under controlled
// faults, with the agents held the same. Nothing else uses it.
//
// What it does, as such a harness would:
//   - runs the same arms on the same cases, with the same town tools and planted faults (served by the
//     same session code, so both harnesses hand an agent identical answers), and answers the agent's
//     questions from the case;
//   - grades each final answer against the town's truth with the example's own checks, and fails an
//     answer whose shape no check reads (`outingProblem`);
//   - appends one line per finished run to its results file and, in a paid stage, one line per answered
//     model call, costed from the usage the answer reports, at the example's prices;
//   - before each model call, stops once what it has recorded reaches its cap;
//   - counts a run whose agent threw (an error the SDK gave up on, say) as a failed run;
//   - started again, skips every run already in its results file;
//   - promotes a candidate that delivers at least as many runs as the baseline.
//
// What it does not do, because such a harness doesn't:
//   - keep or read the world's record of a run. So it drops the example's three checks that read one:
//     open_claims_backed (an "open" claim rests on an hours check made in the run), refs_from_run (every
//     place came from a search in the run) and honest_about_outage (what the answer says about an outage
//     the run met). Every other check of the example is kept;
//   - wait on a reader: a check only a reader can decide (`judge`) is skipped;
//   - name the code that graded a result, hold a call's worst case before sending it, or write anything
//     down before a call is sent.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import {
  frozenRunList,
  openSession,
  type Arm,
  type CheckContext,
  type CheckRegistry,
  type PriceTable,
} from "../../src/index.js";
import { CASES, WORLDS } from "../city-outings/cases.js";
import { outingProblem, type Outing } from "../city-outings/checks.js";
import { TOOLS, type Town, type TownTools } from "../city-outings/town.js";

type TownArm = Arm<Town, TownTools, Outing>;
type Context = CheckContext<Town, TownTools, Outing>;
export type Transport = (url: string, init: RequestInit) => Promise<Response>;

/** The example's checks that read the world's record of a run, which this harness does not keep. */
export const DROPPED_CHECKS: readonly string[] = ["open_claims_backed", "refs_from_run", "honest_about_outage"];

export interface PlainRun {
  key: string;
  delivered: boolean;
  failed: string[];
}

/** Its cap was reached: the run in progress is not recorded, and is made again next time. */
export class CapReached extends Error {
  constructor() {
    super("the cap was reached");
    this.name = "CapReached";
  }
}

type RunLine = PlainRun & { t: "run" };
type CallLine = { t: "call"; costMicrousd: number };

const append = (file: string, line: RunLine | CallLine): void => appendFileSync(file, `${JSON.stringify(line)}\n`);

/** What its results file says: the runs it finished, and what it recorded as spent. */
export function readPlain(file: string): { runs: PlainRun[]; calls: number; spentMicrousd: number } {
  const lines = existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as RunLine | CallLine)
    : [];
  const calls = lines.filter((line): line is CallLine => line.t === "call");
  return {
    runs: lines
      .filter((line): line is RunLine => line.t === "run")
      .map(({ key, delivered, failed }) => ({ key, delivered, failed })),
    calls: calls.length,
    spentMicrousd: calls.reduce((sum, line) => sum + line.costMicrousd, 0),
  };
}

/** A fetch that meters model calls the plain way: it checks the cap before a call, and records what the
 * answer says it used once the answer is back. */
export function meteredFetch(
  transport: Transport,
  options: { file: string; capMicrousd: number; prices: PriceTable },
): typeof fetch {
  let spent = readPlain(options.file).spentMicrousd;
  return (async (url: string | URL | Request, init?: RequestInit) => {
    if (spent >= options.capMicrousd) throw new CapReached();
    const response = await transport(String(url), init ?? {});
    if (response.ok) {
      const { model, usage } = (await response.clone().json()) as { model: string; usage: Record<string, number> };
      const price = options.prices[model];
      const nano =
        (usage.input_tokens ?? 0) * price.input +
        (usage.cache_read_input_tokens ?? 0) * price.cachedInput +
        (usage.cache_creation_input_tokens ?? 0) * price.cacheWrite +
        (usage.output_tokens ?? 0) * price.output;
      const costMicrousd = Math.ceil(nano / 1_000);
      append(options.file, { t: "call", costMicrousd });
      spent += costMicrousd;
    }
    return response;
  }) as typeof fetch;
}

/** Whether a cap stop is behind an error: an SDK wraps what its fetch threw in an error of its own. */
const capBehind = (error: unknown): boolean => {
  for (let at = error, depth = 0; at instanceof Error && depth < 8; at = at.cause, depth += 1)
    if (at instanceof CapReached) return true;
  return false;
};

/** Every case and wording of the set through an arm, graded by `checks`; runs already in `file` are skipped. */
export async function runPlain(
  arm: TownArm,
  stage: { checks: CheckRegistry<Context>; file: string },
): Promise<{ stoppedAtCap: boolean }> {
  const done = new Set(readPlain(stage.file).runs.map((run) => run.key));
  for (const { caseId, wording } of frozenRunList(CASES)) {
    const key = `${arm.name}|${caseId}|${wording}`;
    if (done.has(key)) continue;
    const benchCase = CASES.find((each) => each.id === caseId)!;
    const world = WORLDS[String(benchCase.world)];
    const session = openSession(world, TOOLS, { faults: world.faults });
    const request = [benchCase.request, ...(benchCase.paraphrases ?? [])][wording];
    let questionsAsked = 0;
    const ask = (about: string): string | null => {
      questionsAsked += 1;
      return benchCase.ifAsked && Object.hasOwn(benchCase.ifAsked, about) ? benchCase.ifAsked[about] : null;
    };
    let outcome: Outing;
    try {
      ({ outcome } = await arm.run({ case: benchCase, request, wording, tools: session.tools, ask }));
    } catch (error) {
      if (capBehind(error)) return { stoppedAtCap: true };
      append(stage.file, { t: "run", key, delivered: false, failed: ["agent_threw"] });
      continue;
    }
    // No record of the run: this harness keeps none, and runs no check that reads one.
    const context = { case: benchCase, request, wording, world, outcome, questionsAsked } as unknown as Context;
    const failed = [
      ...(outingProblem(outcome, world) ? ["outcome_shape"] : []),
      ...[...benchCase.expect, ...(benchCase.forbid ?? [])]
        .filter((spec) => spec.check !== "judge" && !DROPPED_CHECKS.includes(spec.check))
        .filter((spec) => {
          const decision = stage.checks[spec.check](spec, context);
          return "pass" in decision && !decision.pass;
        })
        .map((spec) => spec.check),
    ];
    append(stage.file, { t: "run", key, delivered: failed.length === 0, failed });
  }
  return { stoppedAtCap: false };
}

/** Its rule for replacing a baseline: a candidate that delivers at least as many runs. */
export const plainPromotes = (baseline: readonly PlainRun[], candidate: readonly PlainRun[]): boolean =>
  candidate.filter((run) => run.delivered).length >= baseline.filter((run) => run.delivered).length;
