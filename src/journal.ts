// The journal of paid runs.
//
// One file, one line per event, and every line is on disk before the thing it guards happens:
//
//   header     which frozen set, which code (the bench's tools and checks, the arm's, and this
//              library's version) and which configuration (arms, models, efforts, limits) the file
//              belongs to. Results are reused only under the same header; results graded by other
//              code can be graded again (`regrade`), never reused as they are.
//   run        a run is about to start: whether its calls will be written one by one, and the most
//              it was admitted at.
//   dispatch   a model call is about to be sent, with the most it can cost.
//   settled    that call came back: what it cost, what answered, the tokens. A call that failed in a
//              way nobody can price is settled at what was held for it, and marked.
//   result     the run's record and its answer. A run the cap cut short is marked incomplete.
//   reading    what a reader found (the safety reading of an answer, the blind reading of a pair). A
//              reading is a run of its own: named before it starts, its call held and written.
//   again      the decision to make an interrupted run again. What its earlier attempt spent, or
//              may have spent, stays counted.
//
// Reading the file back therefore says, whatever killed the process:
//
//   what was spent        every settled call, plus every call that was sent and never settled at the
//                         most it could have cost. At worst too much, never too little.
//   what is done          runs with a whole result. They are never made again.
//   what was interrupted  runs that started and have no result. They are not made again on their own
//                         either: the call that was in flight may have been billed, and running it
//                         again is a decision, not a retry. The decision is a line of its own
//                         (`again`), so the file also says which results had an earlier attempt.
//
// A run whose calls are not written one by one (an arm that only reports what it cost) is counted at
// what its result says, and at the most it was admitted at when it has no result.
//
// A last line cut short guards nothing that happened (the call it was announcing was never sent), so
// it is dropped and said. A line that cannot be read anywhere else means the spend is not known, and
// nothing more is run.
//
// One process holds the file at a time. A process works out what is left under the cap once, when it
// opens the journal, and keeps count in its own memory from then on: two processes on one journal
// would each believe all of what is left is theirs. So an open journal is marked with the process
// that holds it (a file beside it), and a second process is refused and told who has it. A mark whose
// process is gone (it was killed in mid-call) is taken over.

import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { resolve } from "node:path";
import { VERSION } from "./identity.js";
import type { Frozen } from "./manifest.js";
import type { RunRecord } from "./report.js";
import { sameData } from "./stable.js";

/** A journal line that could not be written. What it guards must not happen, and the stage ends: a
 * spend nobody recorded could not be held to the cap. */
export class JournalError extends Error {
  constructor(cause: unknown) {
    super(
      `The journal could not be written, so nothing more is sent or run: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = "JournalError";
  }
}

export interface JournalHeader {
  set: Frozen;
  /** The code the journal's runs are made and graded by: the bench's (`Bench.code`), the arm's (`Arm.code`,
   * or null when it names none), and this library's version, which is filled in when the header is
   * written. A run is the same run only under the same code. */
  code: { bench: string; arm: string | null; replaybench?: string };
  /** Everything else a run's result depends on: the arms and their models and efforts, the limits.
   * Two runs are the same run only under the same configuration. */
  config: unknown;
}

export interface RunIdentity {
  arm: string;
  caseId: string;
  wording: number;
  repeat: number;
}

export const runKey = (row: RunIdentity): string => `${row.arm}|${row.caseId}|${row.wording}|${row.repeat}`;

/** One model call, as the journal knows it. */
export interface CallEvidence {
  id: string;
  model: string;
  pricedAs: string;
  reservedNano: number;
  /** Absent while the call has not settled. */
  costNano?: number;
  /** Why the cost is the reservation and not a measurement. */
  uncertain?: string;
  reportedModel?: string;
  effort?: string;
  inputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  latencyMs?: number;
  status?: number;
  truncated?: boolean;
  /** The region the answer says inference was kept to, when it was not the standard routing. */
  region?: string;
  /** The answer used something its price on record does not cover, which stopped everything. */
  unpriced?: boolean;
}

/** What a settled line may say about its call. Nothing else is taken from it: a settlement never
 * changes which run a call belongs to, what was held for it, or which model it was priced as. */
const EVIDENCE = [
  "costNano",
  "uncertain",
  "reportedModel",
  "effort",
  "inputTokens",
  "cachedInputTokens",
  "cacheWriteTokens",
  "outputTokens",
  "reasoningTokens",
  "latencyMs",
  "status",
  "truncated",
  "region",
  "unpriced",
] as const;

const amount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

export interface RunSpend {
  costNano: number;
  uncertainNano: number;
  calls: CallEvidence[];
}

export interface ResultEntry extends RunIdentity {
  key: string;
  record: RunRecord;
  /** What is kept of the answer for the readers. It stays in this local file; tables carry ids,
   * verdicts and numbers only. */
  answer: unknown;
  /** What the run did, as its arm kept it. Like the answer, it stays in this local file. */
  trace?: unknown[];
  /** What the world's tools were asked and answered, as the world kept it. A verdict can be computed
   * again from it and the answer. */
  toolLog?: unknown[];
  /** Why the run is not a result (the cap stopped it part-way). */
  incomplete?: string;
}

const line = (value: Record<string, unknown>): string => JSON.stringify(value);

/** The code a header names, with this library's version filled in when it names none. */
const codeOf = (header: JournalHeader): Required<JournalHeader["code"]> => ({
  bench: header.code.bench,
  arm: header.code.arm,
  replaybench: header.code.replaybench ?? VERSION,
});

export const headerLine = (header: JournalHeader): string =>
  line({ t: "header", v: 1, set: header.set, code: codeOf(header), config: header.config });
export const runLine = (key: string, how: { metered: boolean; admittedNano: number }): string =>
  line({ t: "run", key, metered: how.metered, admittedNano: how.admittedNano });
export const dispatchLine = (
  call: Pick<CallEvidence, "id" | "model" | "pricedAs" | "reservedNano"> & { key: string },
): string =>
  line({
    t: "dispatch",
    id: call.id,
    key: call.key,
    model: call.model,
    pricedAs: call.pricedAs,
    reservedNano: call.reservedNano,
  });
export const settledLine = (
  call: Omit<CallEvidence, "model" | "pricedAs" | "reservedNano"> & { costNano: number },
): string => line({ t: "settled", ...call });
export const resultLine = (
  row: RunIdentity,
  record: RunRecord,
  answer: unknown,
  more: { incomplete?: string; trace?: unknown[]; toolLog?: unknown[] } = {},
): string =>
  line({
    t: "result",
    key: runKey(row),
    arm: row.arm,
    caseId: row.caseId,
    wording: row.wording,
    repeat: row.repeat,
    record,
    answer,
    ...(more.trace?.length ? { trace: more.trace } : {}),
    ...(more.toolLog?.length ? { toolLog: more.toolLog } : {}),
    ...(more.incomplete ? { incomplete: more.incomplete } : {}),
  });

/** The decision to make an interrupted run again. */
export const againLine = (key: string): string => line({ t: "again", key });

/** What a reader found, under the reading's own key. */
export const readingLine = (key: string, value: unknown): string => line({ t: "reading", key, value });

export interface JournalState {
  ok: true;
  header: JournalHeader | null;
  done: Set<string>;
  interrupted: string[];
  incomplete: string[];
  /** Runs that were interrupted and then, by decision, made again (or are about to be). Their
   * earlier attempts are in what was spent, and in no result's own cost. */
  again: string[];
  /** Everything spent, with every call that never settled counted at its reservation. */
  spentNano: number;
  /** The part of that which is a reservation and not a measurement. */
  uncertainNano: number;
  runs: Map<string, RunSpend>;
  results: ResultEntry[];
  /** What each reading on file found, by the reading's key. */
  readings: Map<string, unknown>;
  tornTail: boolean;
  /** Why an earlier session stopped, if it did: a call cost more than was held for it, or something was
   * spent that no price on record covers. Starting again does not clear it (`SpendGuard.resumed`). */
  stopped: "unpriced_spend" | "bound_exceeded" | null;
}

export type JournalRead = JournalState | { ok: false; reason: string };

/** Reads a journal. With `expected`, a journal written for another set or another configuration is
 * refused. */
export function readJournal(text: string, expected?: JournalHeader): JournalRead {
  const untrusted = (index: number, why: string): JournalRead => ({
    ok: false,
    reason: `Line ${index + 1} of the journal ${why}, so what has been spent is not known. Nothing more is run until the file is looked at.`,
  });
  let header: JournalHeader | null = null;
  let tornTail = false;
  const state = new Map<string, "running" | "done" | "incomplete" | "released">();
  const again = new Set<string>();
  /** What earlier attempts of a run that only reports its cost were admitted at, once made again. */
  const forfeit = new Map<string, number>();
  /** How each run said it would be counted, by its latest run line. */
  const how = new Map<string, { metered: boolean; admittedNano: number }>();
  const without = (entry: Record<string, unknown>, ...keys: string[]): Record<string, unknown> =>
    Object.fromEntries(Object.entries(entry).filter(([name]) => !keys.includes(name)));
  const calls = new Map<string, CallEvidence & { key: string }>();
  const results = new Map<string, ResultEntry>();
  const readings = new Map<string, unknown>();
  /** Model spend a metered run's own ledger claimed beyond what passed the boundary, by run. */
  const beyondWire = new Map<string, number>();
  let unpricedResult = false;
  const rows = text.split("\n");
  const lastWritten = rows.reduce((last, row, index) => (row.trim() ? index : last), -1);

  for (const [index, row] of rows.entries()) {
    if (!row.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(row) as Record<string, unknown>;
      if (!entry || typeof entry !== "object" || typeof entry.t !== "string") throw new Error("not a journal line");
    } catch {
      // Every line is written before what it guards, so a last line cut short guards nothing.
      if (index === lastWritten && !text.endsWith("\n")) {
        tornTail = true;
        break;
      }
      return untrusted(index, "cannot be read");
    }
    if (entry.t === "header") {
      if (header || state.size || calls.size) return untrusted(index, "is a second header");
      const code = entry.code as Record<string, unknown> | undefined;
      if (!code || typeof code.bench !== "string" || typeof code.replaybench !== "string")
        return untrusted(index, "is a header that does not say which code its runs were made and graded by");
      header = {
        set: entry.set as Frozen,
        code: {
          bench: code.bench,
          arm: typeof code.arm === "string" ? code.arm : null,
          replaybench: code.replaybench,
        },
        config: entry.config,
      };
      continue;
    }
    if (!header)
      return {
        ok: false,
        reason:
          "The journal has no header saying which set and configuration it belongs to, so its results cannot be reused. Nothing more is run until the file is looked at.",
      };
    const key = typeof entry.key === "string" ? entry.key : "";
    if (entry.t === "run") {
      // A run is started once, again after the cap cut it short, or again by decision; never on top
      // of a result, and never while an earlier start of it may still have a call out.
      const before = state.get(key);
      if (before === "done" || before === "running")
        return untrusted(
          index,
          before === "done"
            ? "starts again a run that already has its result"
            : "starts again a run that was interrupted, with no decision to make it again",
        );
      if (!amount(entry.admittedNano ?? 0)) return untrusted(index, "admits a run at an amount that is not one");
      state.set(key, "running");
      how.set(key, {
        metered: entry.metered !== false,
        admittedNano: typeof entry.admittedNano === "number" ? entry.admittedNano : 0,
      });
      continue;
    }
    if (entry.t === "dispatch") {
      const id = String(entry.id);
      if (!state.has(key)) return untrusted(index, "announces a call for a run that was never named");
      if (calls.has(id) || !amount(entry.reservedNano))
        return untrusted(index, "announces a call a second time, or without what was held for it");
      calls.set(id, {
        id,
        key,
        model: String(entry.model),
        pricedAs: String(entry.pricedAs),
        reservedNano: entry.reservedNano,
      });
      continue;
    }
    if (entry.t === "settled") {
      const call = calls.get(String(entry.id));
      if (!call || call.costNano !== undefined || !amount(entry.costNano))
        return untrusted(
          index,
          "settles a call that was never announced, settles one twice, or settles one at an amount that is not one",
        );
      for (const field of EVIDENCE)
        if (entry[field] !== undefined) (call as unknown as Record<string, unknown>)[field] = entry[field];
      continue;
    }
    if (entry.t === "result") {
      if (!state.has(key)) return untrusted(index, "is the result of a run that was never named");
      const result = without(entry, "t") as unknown as ResultEntry;
      const record = result.record as RunRecord | undefined;
      // A result is the run its key names, and its record says so.
      const named =
        typeof result.arm === "string" &&
        typeof result.caseId === "string" &&
        Number.isInteger(result.wording) &&
        Number.isInteger(result.repeat) &&
        runKey(result) === key;
      if (!named || !record || record.caseId !== result.caseId || record.wording !== result.wording)
        return untrusted(index, "is a result whose record names another run than its key");
      // And it was made and graded by the code the journal names.
      if (
        record.gradedBy !== header.code.bench ||
        record.gradedWith !== header.code.replaybench ||
        (record.armCode ?? null) !== header.code.arm
      )
        return untrusted(index, "is a result made or graded by code other than the journal's");
      state.set(key, entry.incomplete ? "incomplete" : "done");
      results.set(key, result);
      const beyond = result.record?.beyondWireMicrousd;
      if (beyond !== undefined && beyond > 0) beyondWire.set(key, (beyondWire.get(key) ?? 0) + beyond * 1_000);
      if ((result.record?.unpricedCalls ?? 0) > 0) unpricedResult = true;
      continue;
    }
    if (entry.t === "again") {
      if (state.get(key) !== "running") return untrusted(index, "decides to make again a run that was not interrupted");
      state.set(key, "released");
      again.add(key);
      const counted = how.get(key);
      if (counted && !counted.metered) forfeit.set(key, (forfeit.get(key) ?? 0) + counted.admittedNano);
      continue;
    }
    if (entry.t === "reading") {
      if (!state.has(key)) return untrusted(index, "is a reading that was never named");
      state.set(key, "done");
      readings.set(key, entry.value);
      continue;
    }
    return untrusted(index, "is of a kind this code does not know");
  }

  if (header && expected) {
    if (!sameData(header.set, expected.set))
      return {
        ok: false,
        reason:
          `This journal was written for another set (${header.set.version}, digest ${String(header.set.digest).slice(0, 12)}); ` +
          `its results are not reused for ${expected.set.version}, digest ${expected.set.digest.slice(0, 12)}.`,
      };
    const was = codeOf(header);
    const now = codeOf(expected);
    const short = (code: string | null): string => (code === null ? "none named" : code.slice(0, 12));
    if (was.replaybench !== now.replaybench)
      return {
        ok: false,
        reason:
          `This journal was written by replaybench ${was.replaybench}, and this is ${now.replaybench}. Its results are not reused: ` +
          "grade them again with this version (`regrade`), which marks every record it grades, or start a new journal.",
      };
    if (was.arm !== now.arm)
      return {
        ok: false,
        reason:
          `This journal's runs were made by another version of the arm (${short(was.arm)}; now ${short(now.arm)}). ` +
          "A run is only the same run made by the same arm, so its results are not reused. Start a new journal for this version.",
      };
    if (was.bench !== now.bench)
      return {
        ok: false,
        reason:
          `This journal's runs were graded by other code (${short(was.bench)}; now ${short(now.bench)}). ` +
          "Its results are not reused as they are: grade them again with this code (`regrade`), which marks every record it grades, " +
          "or start a new journal.",
      };
    if (!sameData(header.config, expected.config))
      return {
        ok: false,
        reason:
          "This journal was written under another configuration (arms, models, efforts or limits); " +
          "a run is only the same run under the same configuration, so its results are not reused.",
      };
  }

  const runs = new Map<string, RunSpend>();
  let spentNano = 0;
  let uncertainNano = 0;
  const book = (key: string, nano: number, unknown: number, call?: CallEvidence): void => {
    const run = runs.get(key) ?? { costNano: 0, uncertainNano: 0, calls: [] };
    run.costNano += nano;
    run.uncertainNano += unknown;
    if (call) run.calls.push(call);
    runs.set(key, run);
    spentNano += nano;
    uncertainNano += unknown;
  };
  for (const { key, ...call } of calls.values()) {
    const counted = call.costNano ?? call.reservedNano;
    book(key, counted, call.costNano === undefined || call.uncertain !== undefined ? counted : 0, call);
  }
  // Spend a metered run's own ledger claimed beyond the wire: counted, as the stage counted it, and in doubt.
  for (const [key, nano] of beyondWire) book(key, nano, nano);
  // A run whose calls were not written one by one: what its result says, or what it was admitted at.
  for (const [key, counted] of how) {
    if (counted.metered) continue;
    const finished = state.get(key) !== "running";
    const record = results.get(key)?.record;
    const nano = finished ? Math.max(0, Math.round((record?.costMicrousd ?? 0) * 1_000)) : counted.admittedNano;
    // A result with a call nobody could price is a floor, not a measurement.
    book(key, nano, finished && (record?.unpricedCalls ?? 0) === 0 ? 0 : nano);
  }
  // And the attempts of such a run that were interrupted before it was made again: nobody saw what they cost.
  for (const [key, nano] of forfeit) book(key, nano, nano);
  const settledCalls = [...calls.values()];
  const stopped = settledCalls.some((call) => call.costNano !== undefined && call.costNano > call.reservedNano)
    ? "bound_exceeded"
    : settledCalls.some((call) => call.unpriced === true) || unpricedResult
      ? "unpriced_spend"
      : null;
  const keysIn = (wanted: "running" | "done" | "incomplete"): string[] =>
    [...state].filter(([, value]) => value === wanted).map(([key]) => key);
  return {
    ok: true,
    header,
    done: new Set(keysIn("done")),
    interrupted: keysIn("running"),
    incomplete: keysIn("incomplete"),
    again: [...again],
    spentNano,
    uncertainNano,
    runs,
    results: [...results.values()],
    readings,
    tornTail,
    stopped,
  };
}

/** A result's record, carrying what every attempt of its run spent (a failed attempt's cost belongs to
 * the answer that was finally delivered), and every call of it that no price on record covered. */
export function wholeRecord(journal: JournalState, entry: ResultEntry): RunRecord {
  const spend = journal.runs.get(entry.key);
  if (!spend) return entry.record;
  const unpriced = spend.calls.filter((call) => call.unpriced === true).length;
  return {
    ...entry.record,
    costMicrousd: Math.max(entry.record.costMicrousd, Math.ceil(spend.costNano / 1_000)),
    unpricedCalls: Math.max(entry.record.unpricedCalls, unpriced),
  };
}

/** The finished results on file (of one arm, when it is named), each record carrying what every
 * attempt of its run spent and every call of it nobody could price. */
export function finishedRecords(journal: JournalState, arm?: string): RunRecord[] {
  return journal.results
    .filter((entry) => !entry.incomplete && (arm === undefined || entry.arm === arm))
    .map((entry) => wholeRecord(journal, entry));
}

/** The runs of a list still to make, in the list's own order: not done, and not interrupted. An
 * interrupted run may have been billed for a call nobody saw return; making it again is a decision. */
export function stillToRun<T extends RunIdentity>(rows: readonly T[], journal: JournalState): T[] {
  const held = new Set(journal.interrupted);
  return rows.filter((row) => !journal.done.has(runKey(row)) && !held.has(runKey(row)));
}

/** Whether a process with this id is running (one this process may not signal is still running). */
const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** The journals this process holds open, by path: its own id in a mark means nothing without this,
 * since a process that died may have had the same id. */
const heldHere = new Set<string>();

export type OpenJournal =
  { ok: true; state: JournalState; write: (line: string) => void; close: () => void } | { ok: false; reason: string };

/** The journal as a file. Opening it marks it as held by this process (and refuses a journal another
 * running process holds), then reads what is there (and refuses a file that belongs to another set or
 * configuration, or that cannot be trusted, leaving it as it was found). A new file gets its header;
 * a last line cut short by a death is cut off before anything is written after it. `write` returns
 * only when the line is on disk, and throws when this process has lost the journal to another: the
 * line being written then is on file and must not be acted on, and nothing is written after it. */
export function openJournalFile(given: string, header: JournalHeader): OpenJournal {
  // One journal, one name: "a/j.jsonl" and "a/./j.jsonl" are the same file, and one process may not hold it twice.
  const path = resolve(given);
  const mark = `${path}.lock`;
  const mine = String(process.pid);
  const holder = (): string => {
    try {
      return readFileSync(mark, "utf8").trim();
    } catch {
      return "";
    }
  };
  // Created only if it is not there: of two processes that start together, one gets it.
  const take = (): boolean => {
    try {
      writeFileSync(mark, mine, { flag: "wx" });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  };
  const heldBy = (pid: string): { ok: false; reason: string } => ({
    ok: false,
    reason: [
      `Another process (${pid}) holds this journal.`,
      "Two processes on one journal would each count all of what is left under the cap as theirs,",
      "so only one runs at a time: wait for it to finish, then start this again.",
      "If no such command is running, the mark was left by one that was killed and its number has since",
      `gone to another program: remove ${mark} and start this again.`,
    ].join(" "),
  });
  if (heldHere.has(path)) return heldBy(mine);
  if (!take()) {
    const pid = holder();
    if (/^\d+$/.test(pid) && pid !== mine && isRunning(Number(pid))) return heldBy(pid);
    // Its holder is gone, and left its mark behind.
    rmSync(mark, { force: true });
    if (!take()) return heldBy(holder() || "unknown");
  }
  const release = (): void => {
    heldHere.delete(path);
    if (holder() === mine) rmSync(mark, { force: true });
  };
  heldHere.add(path);
  // The mark is taken before the file is read: a process that lost the journal wrote its last line
  // before it found out (see `write`), so everything it sent is in what is read here.
  let file: number;
  let state: JournalState;
  try {
    const before = existsSync(path) ? readFileSync(path, "utf8") : "";
    const read = readJournal(before, header);
    if (!read.ok) {
      release();
      return read;
    }
    state = read;
    if (state.tornTail) truncateSync(path, Buffer.byteLength(before.slice(0, before.lastIndexOf("\n") + 1)));
    file = openSync(path, "a");
  } catch (error) {
    release();
    throw error;
  }
  const lost = (now: string, wrote: boolean): Error =>
    new Error(
      [
        `This process no longer holds the journal: ${now ? `process ${now}` : "nobody"} does.`,
        wrote
          ? "The line it just wrote is on file, and what it announced was not done."
          : "Nothing more is written or sent from here.",
      ].join(" "),
    );
  const write = (row: string): void => {
    // A process that has lost the journal writes nothing more: what it would write next is the
    // failure the loss itself caused, and that is not a result.
    const before = holder();
    if (before !== mine) throw lost(before, false);
    // The whole line, however many writes it takes: half a line on disk would read as a torn tail and
    // be dropped, with the call it announced.
    const bytes = Buffer.from(`${row}\n`);
    for (let offset = 0; offset < bytes.length;) offset += writeSync(file, bytes, offset, bytes.length - offset);
    fsyncSync(file);
    // Written first, checked second: whoever holds the journal now took its mark before reading the
    // file, so if the mark is still this process's, this line was there to be read.
    const now = holder();
    if (now !== mine) throw lost(now, true);
  };
  // A process that ends in an orderly way without closing the journal does not leave its mark.
  process.once("exit", release);
  if (!state.header) write(headerLine(header));
  return {
    ok: true,
    state,
    write,
    close: () => {
      process.off("exit", release);
      closeSync(file);
      release();
    },
  };
}
