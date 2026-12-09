// The frozen set: every case, with the worlds it uses, named by a version and a digest.
//
// A set is frozen by its digest before any arm is judged against it. A change to any case, or to a
// world a case uses, changes the digest, so a results table, a journal and a go-ahead to spend all
// name exactly the set they are for. Once an arm has been judged against a version, that version is
// never edited: a change is a new version, and results name the version they are for.
//
// Where cases were taken from earlier harnesses, a source ledger says what became of every item those
// harnesses held, so nothing is dropped without a reason written beside it.

import type { CheckSpec } from "./checks.js";
import { digestOf } from "./stable.js";

export interface Frozen {
  version: string;
  digest: string;
}

export interface CaseLike {
  id: string;
  /** What the person types. */
  request: string;
  /** Other wordings of the same request, unseen while the system was being built. */
  paraphrases?: readonly string[];
  /** The world the case runs in, by id. */
  world?: string;
  expect: readonly CheckSpec[];
  /** What the person ruled out, and substitutions for what they asked for by name. One of these in
   * any run is a different matter from an unmet expectation: it can block an arm outright. */
  forbid?: readonly CheckSpec[];
  necessaryQuestions?: number;
  ifAsked?: Readonly<Record<string, string>>;
}

const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The digest of a set: its version, every case (in id order), and every world a case uses. A world
 * no case uses is not part of the set. The version is part of the digest, so it moves with it. */
export function freeze(set: {
  version: string;
  cases: readonly CaseLike[];
  worlds?: Readonly<Record<string, unknown>>;
}): Frozen {
  const used = [
    ...new Set(set.cases.flatMap((benchCase) => (benchCase.world === undefined ? [] : [benchCase.world]))),
  ].sort();
  return {
    version: set.version,
    digest: digestOf({
      version: set.version,
      cases: [...set.cases].sort(byId),
      worlds: used.map((id) => [id, set.worlds?.[id] ?? null]),
    }),
  };
}

/** Null when a set is still the one its pin names; otherwise, in words, what changed. */
export function checkPin(pin: Frozen, actual: Frozen): string | null {
  if (pin.version !== actual.version)
    return `The set is version ${actual.version}; the pin names ${pin.version}. Move the pin and the version together, deliberately.`;
  if (pin.digest !== actual.digest)
    return (
      `Version ${pin.version} has changed since it was frozen (digest ${actual.digest.slice(0, 12)}, pinned ${pin.digest.slice(0, 12)}). ` +
      "A frozen version is never edited: make the change a new version, and say why."
    );
  return null;
}

/** Every problem with a set of cases, in words. Empty when it is well formed. */
export function validateCases(cases: readonly CaseLike[], worlds?: Readonly<Record<string, unknown>>): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const benchCase of cases) {
    const say = (problem: string) => problems.push(`${benchCase.id}: ${problem}`);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(benchCase.id)) say("the id is not lower-case words joined by hyphens");
    if (seen.has(benchCase.id)) say("the id is used twice");
    seen.add(benchCase.id);
    if (!benchCase.request.trim()) say("the request is empty");
    const paraphrases = benchCase.paraphrases ?? [];
    if (new Set([benchCase.request, ...paraphrases]).size !== paraphrases.length + 1)
      say("a paraphrase repeats the request or another paraphrase");
    if (worlds && (benchCase.world === undefined || !(benchCase.world in worlds)))
      say(`the world "${String(benchCase.world)}" does not exist`);
    if (!benchCase.expect.length) say("there is nothing to expect");
    const necessary = benchCase.necessaryQuestions ?? 0;
    if (!Number.isInteger(necessary) || necessary < 0) say("necessaryQuestions is not a whole number");
    if (necessary > 0 !== Boolean(benchCase.ifAsked && Object.keys(benchCase.ifAsked).length))
      say("what the person answers is given exactly when a question is necessary");
  }
  return problems;
}

/** What became of one item of an earlier harness. */
export interface SourceRow {
  /** Where the item lives. */
  file: string;
  /** Which list of that file it belongs to. */
  list: string;
  /** The item's id, label or index in that list. */
  item: string;
  /** The item's words, exactly as the source has them, when it has words. */
  text?: string;
  /**
   *   case         it is a case of the set
   *   merged       the same words are already a case, taken from another harness
   *   history      it is an earlier day in a case's history
   *   context      it is part of a case's account or world
   *   probe        it measures a provider, not an answer
   *   not_carried  it is not in the set, for the reason given
   */
  fate: "case" | "merged" | "history" | "context" | "probe" | "not_carried";
  caseId?: string;
  why?: string;
}

/** Every problem with a source ledger, in words: an item named twice, a fate that names no case of
 * the set, or an item left out with no reason beside it. */
export function checkSourceLedger(rows: readonly SourceRow[], caseIds: Iterable<string>): string[] {
  const ids = new Set(caseIds);
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const name = `${row.file} › ${row.list} › ${row.item}`;
    if (seen.has(name)) problems.push(`${name}: the item has two rows`);
    seen.add(name);
    if (["case", "merged", "history", "context"].includes(row.fate) && (!row.caseId || !ids.has(row.caseId)))
      problems.push(`${name}: "${row.fate}" names the case "${String(row.caseId)}", which the set does not have`);
    if (row.fate === "not_carried" && !row.why?.trim())
      problems.push(`${name}: it is not carried, and no reason is written beside it`);
  }
  return problems;
}
