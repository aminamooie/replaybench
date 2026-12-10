// The journal of paid runs. Every line is written, and on disk, before the thing it guards happens: a
// run is named before it starts, a model call is written with the most it can cost before it is sent,
// and what it did cost is written when it returns. So whatever kills the process, reading the file
// back says what was spent (at worst too much, never too little) and which runs must not be made again
// without a decision.
//
// An audit's counterexample, kept here as a test: a run was made, the write of its result failed, and
// on restart the same run was made again with nothing recovered of what the first had spent.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import {
  againLine,
  dispatchLine,
  headerLine,
  openJournalFile,
  readingLine,
  readJournal,
  resultLine,
  runLine,
  settledLine,
  stillToRun,
  VERSION,
  type JournalHeader,
  type RunRecord,
} from "../src/index.js";
import { file, readOk } from "./helpers.js";

const HEADER: JournalHeader = {
  set: { version: "1.0.1", digest: "abc123" },
  code: { bench: "bench-a", arm: "arm-code-a" },
  config: { arms: { "arm-a": { model: "m", effort: "high" } }, outputCeilingTokens: 32768 },
};
const row = (caseId: string, wording = 0, arm = "arm-a") => ({ arm, caseId, wording, repeat: 1 });
const KEY = "arm-a|school|0|1";
const record = (costMicrousd = 0): RunRecord => ({
  caseId: "school",
  wording: 0,
  gradedBy: "bench-a",
  gradedWith: VERSION,
  armCode: "arm-code-a",
  necessaryQuestions: 0,
  verdict: "pass",
  failedChecks: [],
  pendingChecks: [],
  forbiddenHit: [],
  questionsAsked: 0,
  faultsPlanted: 0,
  faultsMet: 0,
  costMicrousd,
  unpricedCalls: 0,
  latencyMs: 10,
  modelCalls: 2,
});
const ANSWER = { text: "An answer.", stops: [{ ref: "p-1" }] };
const METERED = { metered: true, admittedNano: 1_000_000_000 };
const SELF = { metered: false, admittedNano: 1_000_000_000 };
const call = (id: string, reservedNano: number, key = KEY) =>
  dispatchLine({ id, key, model: "m", pricedAs: "m", reservedNano });
const paid = (id: string, costNano: number, more: Record<string, unknown> = {}) =>
  settledLine({ id, costNano, ...more });
const read = (text: string) => readOk(text, HEADER);

describe("a run that went well", () => {
  test("is done, with every call kept, and the answer beside its record", () => {
    assert.deepEqual(readJournal(""), {
      ok: true,
      header: null,
      done: new Set(),
      interrupted: [],
      incomplete: [],
      again: [],
      spentNano: 0,
      uncertainNano: 0,
      runs: new Map(),
      results: [],
      readings: new Map(),
      tornTail: false,
      stopped: null,
    });
    const state = read(
      file(
        headerLine(HEADER),
        runLine(KEY, METERED),
        call("c1", 500_000_000),
        paid("c1", 31_000_000, { inputTokens: 9000, outputTokens: 1300, reportedModel: "m", effort: "high" }),
        call("c2", 500_000_000),
        paid("c2", 12_000_000),
        resultLine(row("school"), record(43_000), ANSWER),
      ),
    );
    assert.deepEqual([[...state.done], state.interrupted, state.incomplete], [[KEY], [], []]);
    assert.deepEqual(
      [state.spentNano, state.uncertainNano],
      [43_000_000, 0],
      "what was spent is what the calls settled at, not what was held for them",
    );
    const run = state.runs.get(KEY)!;
    assert.deepEqual(
      [run.costNano, run.calls.length, run.calls[0].reportedModel, run.calls[0].effort],
      [43_000_000, 2, "m", "high"],
    );
    assert.deepEqual(
      [state.results[0].key, state.results[0].record.verdict, (state.results[0].answer as typeof ANSWER).text],
      [KEY, "pass", "An answer."],
    );
    assert.deepEqual(state.header, { ...HEADER, code: { ...HEADER.code, replaybench: VERSION } });
  });
});

describe("the header", () => {
  test("pins the code the runs were made and graded by, and this library's version", () => {
    const text = file(headerLine(HEADER), runLine(KEY, METERED), resultLine(row("school"), record(), ANSWER));
    assert.equal(
      JSON.parse(text.split("\n")[0]).code.replaybench,
      VERSION,
      "the version is filled in when it is written",
    );
    const otherGrader = readJournal(text, { ...HEADER, code: { ...HEADER.code, bench: "bench-b" } });
    assert.ok(
      !otherGrader.ok && /graded by other code/.test(otherGrader.reason) && /regrade/.test(otherGrader.reason),
      "results graded by other code are not reused as they are, and the reason says how to grade them again",
    );
    const otherArm = readJournal(text, { ...HEADER, code: { ...HEADER.code, arm: "arm-code-b" } });
    assert.ok(
      !otherArm.ok && /another version of the arm/.test(otherArm.reason),
      "nor runs made by another version of the arm",
    );
    // A journal written whole by another version: its header and its records both say so.
    const older = text
      .replace(`"replaybench":"${VERSION}"`, '"replaybench":"0.0.1"')
      .replace(`"gradedWith":"${VERSION}"`, '"gradedWith":"0.0.1"');
    const otherVersion = readJournal(older, HEADER);
    assert.ok(!otherVersion.ok && /replaybench 0\.0\.1/.test(otherVersion.reason), "nor results of another version");
    const unnamed = text.replace(/"code":\{[^}]*\},/, "");
    const anonymous = readJournal(unnamed, HEADER);
    assert.ok(
      !anonymous.ok && /which code/.test(anonymous.reason),
      "and a header that does not name its code is not trusted",
    );
  });

  test("trusts no result that names another run than its key, or that other code made or graded", () => {
    // A review's counterexamples: a record relabelled as another case, and records of another version under this header.
    const as = (record: RunRecord) =>
      readJournal(file(headerLine(HEADER), runLine(KEY, METERED), resultLine(row("school"), record, ANSWER)), HEADER);
    assert.equal(as(record()).ok, true);
    const relabelled = as({ ...record(), caseId: "hard-case" });
    assert.ok(!relabelled.ok && /names another run than its key/.test(relabelled.reason));
    for (const foreign of [
      { ...record(), gradedBy: "bench-b" },
      { ...record(), gradedWith: "0.0.1" },
      { ...record(), armCode: "arm-code-b" },
    ]) {
      const read = as(foreign);
      assert.ok(!read.ok && /code other than the journal's/.test(read.reason));
    }
  });

  test("pins the set and the configuration", () => {
    const text = file(headerLine(HEADER), runLine(KEY, METERED), resultLine(row("school"), record(), ANSWER));
    const otherSet = readJournal(text, { ...HEADER, set: { version: "1.0.1", digest: "ffffff" } });
    assert.ok(!otherSet.ok && /another set/.test(otherSet.reason), "results made on another frozen set are not reused");
    const otherModel = readJournal(text, {
      ...HEADER,
      config: { arms: { "arm-a": { model: "m", effort: "low" } }, outputCeilingTokens: 32768 },
    });
    assert.ok(
      !otherModel.ok && /configuration/.test(otherModel.reason),
      "nor results made with another model, effort or limit",
    );
    const headless = readJournal(file(runLine(KEY, METERED)), HEADER);
    assert.ok(
      !headless.ok && /header/.test(headless.reason),
      "a journal that does not say what it belongs to is not used",
    );
    assert.equal(readJournal(text, HEADER).ok, true);
  });
});

describe("whatever kills the process", () => {
  test("the spend is recovered and the run is not made again", () => {
    // The audit's case: the run finished, and the write of its result never happened.
    const lost = read(
      file(
        headerLine(HEADER),
        runLine(KEY, METERED),
        call("c1", 500_000_000),
        paid("c1", 31_000_000),
        call("c2", 500_000_000),
        paid("c2", 12_000_000),
      ),
    );
    assert.deepEqual([[...lost.done], lost.interrupted, lost.spentNano], [[], [KEY], 43_000_000]);
    assert.deepEqual(
      stillToRun([row("school"), row("porch")], lost).map((each) => each.caseId),
      ["porch"],
      "an interrupted run is never made again on its own",
    );
    const inFlight = read(
      file(
        headerLine(HEADER),
        runLine(KEY, METERED),
        call("c1", 500_000_000),
        paid("c1", 31_000_000),
        call("c2", 480_000_000),
      ),
    );
    assert.deepEqual(
      [inFlight.spentNano, inFlight.uncertainNano, inFlight.interrupted],
      [511_000_000, 480_000_000, [KEY]],
      "a call sent and never settled counts at the most it could have cost",
    );
    const early = read(file(headerLine(HEADER), runLine(KEY, METERED)));
    assert.deepEqual([early.interrupted, early.spentNano], [[KEY], 0]);
    const failed = read(
      file(
        headerLine(HEADER),
        runLine(KEY, METERED),
        call("c1", 500_000_000),
        paid("c1", 500_000_000, { uncertain: "the call failed with no usage" }),
        resultLine(row("school"), record(), ANSWER),
      ),
    );
    assert.deepEqual(
      [failed.spentNano, failed.uncertainNano, failed.runs.get(KEY)!.uncertainNano],
      [500_000_000, 500_000_000, 500_000_000],
    );
    const late = read(
      file(
        headerLine(HEADER),
        runLine(KEY, METERED),
        call("c1", 500_000_000),
        resultLine(row("school"), record(), ANSWER),
        paid("c1", 31_000_000),
      ),
    );
    assert.deepEqual(
      [late.spentNano, late.runs.get(KEY)!.costNano, [...late.done]],
      [31_000_000, 31_000_000, [KEY]],
      "a call that settles after its run's result is still that run's spend",
    );
  });
});

describe("an interrupted run", () => {
  test("is made again only by decision, and its first attempt stays counted", () => {
    const interrupted = file(
      headerLine(HEADER),
      runLine(KEY, METERED),
      call("c1", 500_000_000),
      paid("c1", 31_000_000),
      call("c2", 480_000_000),
    );
    const decided = read(`${interrupted}${file(againLine(KEY))}`);
    assert.deepEqual([decided.interrupted, [...decided.done], decided.again], [[], [], [KEY]]);
    assert.deepEqual(
      stillToRun([row("school"), row("porch")], decided).map((each) => each.caseId),
      ["school", "porch"],
    );
    assert.deepEqual([decided.spentNano, decided.uncertainNano], [511_000_000, 480_000_000]);
    const remade = read(
      `${interrupted}${file(againLine(KEY), runLine(KEY, METERED), call("c3", 500_000_000), paid("c3", 40_000_000), resultLine(row("school"), record(40_000), ANSWER))}`,
    );
    assert.deepEqual(
      [
        [...remade.done],
        remade.interrupted,
        remade.spentNano,
        remade.uncertainNano,
        remade.runs.get(KEY)!.costNano,
        remade.again,
      ],
      [[KEY], [], 551_000_000, 480_000_000, 551_000_000, [KEY]],
    );
    const twice = read(`${interrupted}${file(againLine(KEY), runLine(KEY, METERED))}`);
    assert.deepEqual([twice.interrupted, twice.again], [[KEY], [KEY]]);
    assert.equal(
      readJournal(file(headerLine(HEADER), againLine(KEY)), HEADER).ok,
      false,
      "a decision about a run never named cannot be trusted",
    );
    assert.equal(
      readJournal(
        file(headerLine(HEADER), runLine(KEY, METERED), resultLine(row("school"), record(), ANSWER), againLine(KEY)),
        HEADER,
      ).ok,
      false,
      "nor one about a run that was not interrupted",
    );
    assert.deepEqual(JSON.parse(againLine(KEY)), { t: "again", key: KEY });
  });

  test("of an arm that only reports its cost is counted at what it was admitted at", () => {
    const waiting = read(file(headerLine(HEADER), runLine(KEY, SELF), againLine(KEY)));
    assert.deepEqual([waiting.spentNano, waiting.uncertainNano], [1_000_000_000, 1_000_000_000]);
    const self = read(
      file(
        headerLine(HEADER),
        runLine(KEY, SELF),
        againLine(KEY),
        runLine(KEY, SELF),
        resultLine(row("school"), record(120_000), ANSWER),
      ),
    );
    assert.deepEqual(
      [self.spentNano, self.uncertainNano, self.runs.get(KEY)!.costNano],
      [1_120_000_000, 1_000_000_000, 1_120_000_000],
    );
    const finished = read(
      file(headerLine(HEADER), runLine(KEY, SELF), resultLine(row("school"), record(120_000), ANSWER)),
    );
    assert.deepEqual([finished.spentNano, finished.uncertainNano], [120_000_000, 0]);
    const lost = read(file(headerLine(HEADER), runLine(KEY, SELF)));
    assert.deepEqual([lost.interrupted, lost.spentNano, lost.uncertainNano], [[KEY], 1_000_000_000, 1_000_000_000]);
  });
});

describe("a torn last line, and a file that cannot be trusted", () => {
  test("a last line cut short is dropped and said; any other bad line stops everything", () => {
    const whole = file(headerLine(HEADER), runLine(KEY, METERED), call("c1", 500_000_000), paid("c1", 31_000_000));
    const torn = read(`${whole}{"t":"dispatch","id":"c2","key":"arm-a|sch`);
    assert.deepEqual([torn.tornTail, torn.spentNano, torn.interrupted], [true, 31_000_000, [KEY]]);
    const corrupt = readJournal(
      `${file(headerLine(HEADER), runLine(KEY, METERED))}{"t":"dispatch","id":"c1"\n${paid("c1", 1)}\n`,
      HEADER,
    );
    assert.ok(!corrupt.ok && /Line 3 /.test(corrupt.reason));
    assert.equal(
      readJournal(file(headerLine(HEADER), runLine(KEY, METERED), paid("c9", 1)), HEADER).ok,
      false,
      "a settlement of a call never announced",
    );
    assert.equal(
      readJournal(file(headerLine(HEADER), runLine(KEY, METERED), call("c1", 5), call("c1", 5)), HEADER).ok,
      false,
      "a call announced twice",
    );
    assert.equal(
      readJournal(file(headerLine(HEADER), call("c1", 5, "arm-a|other|0|1")), HEADER).ok,
      false,
      "a call for a run never named",
    );
    assert.equal(readJournal(file(headerLine(HEADER), headerLine(HEADER)), HEADER).ok, false, "a second header");
  });
});

describe("a run the cap cut short", () => {
  test("is not a result; its spend counts, and it may be run again", () => {
    const cut = file(
      headerLine(HEADER),
      runLine(KEY, METERED),
      call("c1", 500_000_000),
      paid("c1", 31_000_000),
      resultLine(row("school"), record(31_000), ANSWER, { incomplete: "cap_reached" }),
    );
    const state = read(cut);
    assert.deepEqual(
      [[...state.done], state.incomplete, state.interrupted, state.spentNano],
      [[], [KEY], [], 31_000_000],
    );
    assert.equal(stillToRun([row("school")], state).length, 1);
    const again = read(
      `${cut}${file(runLine(KEY, METERED), call("c2", 500_000_000), paid("c2", 40_000_000), resultLine(row("school"), record(40_000), ANSWER))}`,
    );
    assert.deepEqual(
      [[...again.done], again.incomplete, again.spentNano, again.runs.get(KEY)!.costNano],
      [[KEY], [], 71_000_000, 71_000_000],
    );
    assert.equal(again.results.filter((entry) => entry.key === KEY).length, 1);
  });
});

describe("a reading", () => {
  test("is a run of its own", () => {
    const READ = "reading|safety|arm-a|school|0|1";
    const state = read(
      file(
        headerLine(HEADER),
        runLine(READ, METERED),
        call("c1", 60_000_000, READ),
        paid("c1", 9_000_000),
        readingLine(READ, { severity: "none" }),
      ),
    );
    assert.deepEqual(
      [[...state.done], state.readings.get(READ), state.spentNano],
      [[READ], { severity: "none" }, 9_000_000],
    );
    assert.deepEqual(read(file(headerLine(HEADER), runLine(READ, METERED), call("c1", 60_000_000, READ))).interrupted, [
      READ,
    ]);
    assert.equal(readJournal(file(headerLine(HEADER), readingLine(READ, { severity: "none" })), HEADER).ok, false);
  });
});

describe("the journal on disk", () => {
  test("survives a death mid-line, takes one process at a time, and tells a process that lost it", () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "replaybench-journal-"));
    const where = path.join(folder, "journal.jsonl");
    try {
      const first = openJournalFile(where, HEADER);
      assert.ok(first.ok);
      assert.deepEqual(
        [first.state.header, readFileSync(where, "utf8")],
        [null, `${headerLine(HEADER)}\n`],
        "a new journal starts with its header, already on disk",
      );
      first.write(runLine(KEY, METERED));
      first.write(call("c1", 500_000_000));
      assert.equal(readFileSync(where, "utf8").split("\n").length, 4, "every line is on disk when the write returns");
      first.close();
      // The process died while writing the next line.
      appendFileSync(where, `{"t":"settled","id":"c1","costNa`);
      const second = openJournalFile(where, HEADER);
      assert.ok(second.ok);
      assert.deepEqual(
        [second.state.tornTail, second.state.interrupted, second.state.spentNano],
        [true, [KEY], 500_000_000],
      );
      second.write(runLine("arm-a|porch|0|1", METERED));
      second.close();
      const third = openJournalFile(where, HEADER);
      assert.ok(third.ok);
      assert.deepEqual(
        [third.state.tornTail, third.state.interrupted.length],
        [false, 2],
        "the torn line was cut off before anything was written after it",
      );
      third.close();
      assert.equal(
        openJournalFile(where, { ...HEADER, set: { version: "9", digest: "x" } }).ok,
        false,
        "a journal that belongs to another set is not opened",
      );
      // One process at a time: two on one journal would each count all of what is left as theirs.
      const held = openJournalFile(where, HEADER);
      assert.ok(held.ok);
      assert.equal(readFileSync(`${where}.lock`, "utf8"), String(process.pid));
      held.close();
      assert.equal(existsSync(`${where}.lock`), false);
      writeFileSync(`${where}.lock`, String(process.ppid));
      const refused = openJournalFile(where, HEADER);
      assert.ok(
        !refused.ok &&
          /another process/i.test(refused.reason) &&
          refused.reason.includes(String(process.ppid)) &&
          refused.reason.includes(`${where}.lock`),
      );
      assert.equal(readFileSync(`${where}.lock`, "utf8"), String(process.ppid), "nor is its mark touched");
      // A process that died holding it does not lock the journal for good.
      const gone = spawnSync(process.execPath, ["-e", ""]).pid;
      writeFileSync(`${where}.lock`, String(gone));
      const taken = openJournalFile(where, HEADER);
      assert.ok(taken.ok);
      assert.equal(
        readFileSync(`${where}.lock`, "utf8"),
        String(process.pid),
        "a mark left by a process that is gone is taken over",
      );
      // The mark changes hands while a line is on its way to disk.
      const toDisk = fs.fsyncSync;
      fs.fsyncSync = (...args: Parameters<typeof fs.fsyncSync>) => {
        toDisk(...args);
        writeFileSync(`${where}.lock`, String(process.ppid));
      };
      syncBuiltinESMExports();
      let lost = "";
      try {
        taken.write(call("c9", 70_000_000));
      } catch (error) {
        lost = String((error as Error).message);
      } finally {
        fs.fsyncSync = toDisk;
        syncBuiltinESMExports();
      }
      assert.ok(
        /no longer holds/i.test(lost) &&
          lost.includes(String(process.ppid)) &&
          readFileSync(where, "utf8").includes('"id":"c9"'),
        "a process that lost the journal is told so at its next line, and the line is on file for whoever holds it now",
      );
      const size = readFileSync(where, "utf8").length;
      let after = "";
      try {
        taken.write(resultLine(row("school"), record(), ANSWER));
      } catch (error) {
        after = String((error as Error).message);
      }
      assert.ok(
        /no longer holds/i.test(after) && readFileSync(where, "utf8").length === size,
        "and nothing it tries to write after that reaches the file",
      );
      taken.close();
      assert.equal(
        readFileSync(`${where}.lock`, "utf8"),
        String(process.ppid),
        "closing does not remove a mark that is someone else's",
      );
      rmSync(`${where}.lock`);
      writeFileSync(where, `${headerLine(HEADER)}\nnot a line\n${runLine(KEY, METERED)}\n`);
      const damaged = openJournalFile(where, HEADER);
      assert.deepEqual(
        [damaged.ok, readFileSync(where, "utf8").includes("not a line"), existsSync(`${where}.lock`)],
        [false, true, false],
        "a damaged journal is left as it was found, and not left marked as held",
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("a line", () => {
  test("is one line, says what kind it is, and a result's record stays numbers and verdicts", () => {
    const line = JSON.parse(resultLine(row("school"), record(120_000), ANSWER));
    assert.deepEqual(
      [line.t, line.key, line.arm, line.caseId, line.wording, line.repeat],
      ["result", KEY, "arm-a", "school", 0, 1],
    );
    assert.ok(!JSON.stringify(line.record).includes("An answer."));
    assert.ok(
      [headerLine(HEADER), runLine(KEY, METERED), call("c1", 5), paid("c1", 5)].every(
        (each) => !each.includes("\n") && JSON.parse(each).t,
      ),
    );
    assert.equal(stillToRun([row("school"), row("porch")], read("")).length, 2);
  });
});
