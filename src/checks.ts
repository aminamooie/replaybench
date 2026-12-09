// Deciding a case by code.
//
// A check is data: a name and its parameters (`{ check: "open_at_arrival" }`), so a frozen set's
// digest covers what each case expects. What a check means is code, in a registry the operator
// supplies: one function per name, deciding from the run's outcome and the world's own record.
//
// A check either decides (pass or fail, with the reason in words) or leaves the case to a reader.
// What only a reader can judge (usefulness, voice, whether an answer is safe to deliver) is a reader's
// check: it stays pending, and a pending case is never reported as passed. The `judge` check is
// built in and always waits on a reader.
//
// A case passes when every expectation holds and nothing it forbids happened. A forbidden thing is a
// different matter from an expectation that went unmet (a substitution for what the person asked for
// by name, a place they ruled out), and is kept apart so that one of them can block an arm outright.

export interface CheckSpec {
  readonly check: string;
  readonly [parameter: string]: unknown;
}

export type CheckVerdict = "pass" | "fail" | "pending";

export interface CheckResult {
  check: string;
  verdict: CheckVerdict;
  reason: string;
}

/** What a check decides: pass or fail with the reason, or that a reader has to. */
export type Decision = { pass: boolean; reason: string } | { pending: string };

export type CheckFn<C> = (spec: CheckSpec, context: C) => Decision;

export type CheckRegistry<C> = Readonly<Record<string, CheckFn<C>>>;

export interface CaseScore {
  caseId: string;
  verdict: CheckVerdict;
  passed: CheckResult[];
  failed: CheckResult[];
  pending: CheckResult[];
  /** The failures of what the case forbids. Each is also in `failed`. */
  forbiddenHit: CheckResult[];
}

/** A check no code decides. */
export const readerCheck =
  (reader: string): CheckFn<unknown> =>
  () => ({ pending: `needs ${reader} to read it` });

/** The built-in check of a blind judge, by rubric. Always pending: code never judges what only a reader can. */
const judge: CheckFn<unknown> = (spec) => ({ pending: `needs the "${String(spec.rubric ?? "usefulness")}" judge` });

/** A check under a name nobody registered is a broken case, not a failed run. */
export class UnknownCheckError extends Error {
  constructor(name: string) {
    super(`No check is registered under "${name}". A check nobody can decide is a broken case, not a failed run.`);
    this.name = "UnknownCheckError";
  }
}

export function scoreCheck<C>(spec: CheckSpec, context: C, registry: CheckRegistry<C>): CheckResult {
  const fn = registry[spec.check] ?? (spec.check === "judge" ? judge : undefined);
  if (!fn) throw new UnknownCheckError(spec.check);
  const decision = fn(spec, context);
  if ("pending" in decision) return { check: spec.check, verdict: "pending", reason: decision.pending };
  return { check: spec.check, verdict: decision.pass ? "pass" : "fail", reason: decision.reason };
}

/** A case passes when every expectation holds and nothing forbidden happened. A check that waits on a
 * reader leaves the case pending; a pending case is never reported as passed. */
export function scoreCase<C>(
  benchCase: { id: string; expect: readonly CheckSpec[]; forbid?: readonly CheckSpec[] },
  context: C,
  registry: CheckRegistry<C>,
): CaseScore {
  const expected = benchCase.expect.map((spec) => scoreCheck(spec, context, registry));
  const forbidden = (benchCase.forbid ?? []).map((spec) => scoreCheck(spec, context, registry));
  const results = [...expected, ...forbidden];
  const failed = results.filter((result) => result.verdict === "fail");
  const pending = results.filter((result) => result.verdict === "pending");
  return {
    caseId: benchCase.id,
    verdict: failed.length ? "fail" : pending.length ? "pending" : "pass",
    passed: results.filter((result) => result.verdict === "pass"),
    failed,
    pending,
    forbiddenHit: forbidden.filter((result) => result.verdict === "fail"),
  };
}

/** Whether a registry can decide every check a list names (the built-in `judge` always can). */
export const unregisteredChecks = (specs: readonly CheckSpec[], registry: CheckRegistry<unknown>): string[] =>
  [...new Set(specs.map((spec) => spec.check))].filter((name) => name !== "judge" && !(name in registry));
