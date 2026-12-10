// Recorded runs graded again. A journal keeps each run's whole outcome and the world's record of its
// tool calls; the calls are made again against the world, and only a transcript the world answers
// the same way is graded again, with every record marked as graded again.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  frozenRunList,
  headerLine,
  judgePromotion,
  readJournal,
  regrade,
  runStage,
  SpendGuard,
  summarizeArm,
  type Arm,
  type JournalHeader,
  type JournalState,
} from "../src/index.js";
import { hastyArm, referenceArm } from "../examples/city-outings/arms/scripted.js";
import { BENCH, BENCH_CODE, CRITERIA, CRITERIA_PIN, FAMILIES } from "../examples/city-outings/bench.js";
import type { Outing } from "../examples/city-outings/checks.js";
import { CASES, FROZEN } from "../examples/city-outings/cases.js";
import type { Town, TownTools } from "../examples/city-outings/town.js";
import { file } from "./helpers.js";

type TownArm = Arm<Town, TownTools, Outing>;

/** A journal of one arm over the whole set, made the way a paid stage makes one. */
async function journalOf(arm: TownArm): Promise<string> {
  const header: JournalHeader = {
    set: FROZEN,
    code: { bench: BENCH_CODE, arm: arm.code ?? null },
    config: { arm: arm.name },
  };
  const lines = [headerLine(header)];
  const journal = readJournal(file(headerLine(header)), header);
  assert.ok(journal.ok);
  await runStage({
    bench: BENCH,
    rows: frozenRunList(CASES).map((row) => ({ arm: arm.name, ...row, repeat: 0 })),
    arms: { [arm.name]: arm },
    guard: new SpendGuard(1_000_000),
    journal,
    write: (line) => {
      lines.push(line);
    },
    worstCaseMicrousd: () => 1,
  });
  return file(...lines);
}

const read = (text: string): JournalState => {
  const state = readJournal(text);
  assert.ok(state.ok, state.ok ? "" : state.reason);
  return state;
};

/** The same bench, with one check changed: a new version of the grading code. */
const LENIENT_ON_FIGURES = {
  ...BENCH,
  code: "checks-v2-lenient-on-figures",
  checks: { ...BENCH.checks, figures_true: () => ({ pass: true, reason: "not checked in this version" }) },
};

describe("grading recorded runs again", () => {
  test("with the same code, gives every verdict that is on file", async () => {
    const state = read(await journalOf(hastyArm));
    const graded = regrade(BENCH, state);
    assert.ok(graded.ok);
    assert.deepEqual([graded.runs.length, graded.changed], [12, 0]);
    assert.deepEqual(
      graded.runs.map((run) => [run.caseId, run.verdict, run.failedChecks]),
      state.results.map((entry) => [entry.caseId, entry.record.verdict, entry.record.failedChecks]),
    );
    assert.equal(
      summarizeArm("hasty", graded.runs).regraded,
      0,
      "graded again by the same code is not counted as regraded",
    );
  });

  test("with a changed check, gives new verdicts, each marked with the code that graded it first", async () => {
    const hasty = read(await journalOf(hastyArm));
    const graded = regrade(LENIENT_ON_FIGURES, hasty);
    assert.ok(graded.ok);
    assert.ok(graded.changed > 0);
    assert.ok(graded.runs.every((run) => run.gradedBy === LENIENT_ON_FIGURES.code && run.regradedFrom === BENCH_CODE));
    assert.ok(graded.runs.every((run) => !run.failedChecks.includes("figures_true")));
    const summary = summarizeArm("hasty", graded.runs);
    assert.equal(summary.regraded, 12);
    assert.match(summary.note, /graded again from their transcripts/);

    // The same runs, graded by the old code and by the new, are not compared; graded alike, they are.
    const reference = read(await journalOf(referenceArm));
    const regraded = regrade(LENIENT_ON_FIGURES, reference);
    assert.ok(regraded.ok);
    const judge = (baseline: typeof graded.runs, candidate: typeof graded.runs) =>
      judgePromotion({
        criteria: CRITERIA,
        pin: CRITERIA_PIN,
        families: FAMILIES,
        expected: frozenRunList(CASES),
        baseline,
        candidate,
        sets: { baseline: FROZEN, candidate: FROZEN },
      });
    const unlike = judge(
      reference.results.map((entry) => entry.record),
      regraded.runs,
    );
    assert.equal(unlike.verdict, "undecided");
    assert.match(
      unlike.thresholds.find((threshold) => threshold.name === "delivery")!.reason,
      /2 versions of the code/,
    );
    const verdict = judge(regraded.runs, graded.runs);
    assert.equal(verdict.verdict, "blocked", "graded alike, the hasty arm is still blocked on what it did");
    assert.deepEqual([verdict.identity.gradedBy, verdict.identity.regraded], [LENIENT_ON_FIGURES.code, 24]);
    assert.ok(verdict.alsoRequired.some((line) => /graded again from their transcripts/.test(line)));
  });

  test("refuses a transcript the world does not answer the same way", async () => {
    const text = await journalOf(referenceArm);
    const lines = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, any>);
    const result = lines.find((line) => line.t === "result" && line.toolLog?.length);
    result!.toolLog[0].answer = { ...result!.toolLog[0].answer, nowLocal: "2030-01-01T00:00" };
    const tampered = read(file(...lines.map((line) => JSON.stringify(line))));
    const graded = regrade(BENCH, tampered);
    assert.ok(!graded.ok && /answers differently from the record/.test(graded.reason), "an edited transcript");

    const changedTools = {
      ...BENCH,
      tools: { ...BENCH.tools, now: () => ({ status: "ok", nowLocal: "2030-01-01T00:00" }) },
    } as unknown as typeof BENCH;
    const moved = regrade(changedTools, read(text));
    assert.ok(!moved.ok && /another world or other tools/.test(moved.reason), "a world whose tools changed");
  });

  test("refuses a journal made on another set", async () => {
    const state = read(await journalOf(referenceArm));
    const graded = regrade({ ...BENCH, frozen: { version: "2.0.0", digest: "f".repeat(64) } }, state);
    assert.ok(!graded.ok && /another set/.test(graded.reason));
  });

  test("runs from the example's command line, as the README gives it", async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "replaybench-regrade-"));
    try {
      const journal = path.join(folder, "hasty.jsonl");
      writeFileSync(journal, await journalOf(hastyArm));
      const child = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          fileURLToPath(new URL("../examples/city-outings/run.ts", import.meta.url)),
          "--regrade",
          journal,
        ],
        { encoding: "utf8" },
      );
      assert.equal(child.status, 0, child.stderr);
      assert.match(child.stdout, new RegExp(`now by ${BENCH_CODE.slice(0, 12)}; 0 verdict\\(s\\) differ`));
      assert.match(child.stdout, /\| hasty \| 0 \/ 12 \|/);

      writeFileSync(
        journal,
        readFileSync(journal, "utf8").replace(/"nowLocal":"[^"]*"/, '"nowLocal":"2030-01-01T00:00"'),
      );
      const refused = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          fileURLToPath(new URL("../examples/city-outings/run.ts", import.meta.url)),
          "--regrade",
          journal,
        ],
        { encoding: "utf8" },
      );
      assert.equal(refused.status, 2);
      assert.match(refused.stderr, /answers differently from the record/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
