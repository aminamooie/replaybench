// What a result was made by. An audit's counterexample, kept here as a test: graders swapped for ones
// that always pass left the frozen set's pin as it was, and the hasty arm went from 0 to 12 delivered.
// The pin names the cases and worlds; it never named the code that decided them. Now every record
// names the code that graded it, and results graded by different code are never taken for one another.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import {
  digestFiles,
  frozenRunList,
  judgePromotion,
  renderArmTable,
  runArm,
  summarizeArm,
  VERSION,
  type RunRecord,
} from "../src/index.js";
import { hastyArm, referenceArm } from "../examples/city-outings/arms/scripted.js";
import { BENCH, BENCH_CODE } from "../examples/city-outings/bench.js";
import { CRITERIA, CRITERIA_PIN, FAMILIES } from "../examples/city-outings/criteria.js";
import { CASES, FROZEN } from "../examples/city-outings/cases.js";

describe("a digest of source files", () => {
  test("names the files' contents and paths, whatever their line endings", () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "replaybench-code-"));
    try {
      const write = (name: string, text: string) => writeFileSync(path.join(folder, name), text);
      write("checks.ts", "export const a = 1;\nexport const b = 2;\n");
      write("tools.ts", "export const t = 1;\n");
      const first = digestFiles(folder, ["tools.ts", "checks.ts"]);
      assert.equal(first, digestFiles(folder, ["checks.ts", "tools.ts", "checks.ts"]), "in path order, each file once");
      write("checks.ts", "export const a = 1;\r\nexport const b = 2;\r\n");
      assert.equal(digestFiles(folder, ["checks.ts", "tools.ts"]), first, "line endings are not code");
      write("checks.ts", "export const a = 1;\nexport const b = 3;\n");
      assert.notEqual(digestFiles(folder, ["checks.ts", "tools.ts"]), first, "a changed check is other code");
      write("other.ts", readFileSync(path.join(folder, "tools.ts"), "utf8"));
      assert.notEqual(
        digestFiles(folder, ["checks.ts", "other.ts"]),
        digestFiles(folder, ["checks.ts", "tools.ts"]),
        "and so is the same text under another name",
      );
      assert.equal(
        digestFiles(new URL(`file://${folder}/`), ["checks.ts", "tools.ts"]),
        digestFiles(folder, ["checks.ts", "tools.ts"]),
        "a root may be a file URL",
      );
      assert.throws(() => digestFiles(folder, []), /at least one file/);
      assert.throws(() => digestFiles(folder, ["../escape.ts"]), /not a path inside the root/);
      assert.throws(() => digestFiles(folder, [path.join(folder, "checks.ts")]), /not a path inside the root/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("the library's version is the package's", () => {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version: string;
    };
    assert.equal(VERSION, manifest.version);
  });
});

describe("every result names the code that made and graded it", () => {
  test("a record carries the bench's code and the arm's own", async () => {
    const reference = await runArm(BENCH, referenceArm);
    assert.ok(
      reference.runs.every(
        (run) => run.gradedBy === BENCH_CODE && run.gradedWith === VERSION && run.armCode === referenceArm.code,
      ),
    );
    assert.deepEqual(reference.code, { bench: BENCH_CODE, arm: referenceArm.code });
    assert.ok(
      renderArmTable([reference.summary], FROZEN).includes(
        `Graded by code ${BENCH_CODE.slice(0, 12)} (replaybench ${VERSION}).`,
      ),
    );
  });

  test("the version of replaybench is part of what graded a run", async () => {
    const reference = await runArm(BENCH, referenceArm);
    const older = reference.runs.map((run) => ({ ...run, gradedWith: "0.0.1" }));
    const verdict = judgePromotion({
      criteria: CRITERIA,
      pin: CRITERIA_PIN,
      families: FAMILIES,
      expected: frozenRunList(CASES),
      baseline: older,
      candidate: reference.runs,
      sets: { baseline: FROZEN, candidate: FROZEN },
    });
    assert.equal(verdict.verdict, "undecided", "the same bench code under another version is not the same grading");
    assert.equal(verdict.identity.gradedWith, null);
  });

  test("a summary of runs made by two versions of an arm says it is not one measurement", async () => {
    const reference = await runArm(BENCH, referenceArm);
    const halves = reference.runs.map((run, index) => (index % 2 ? { ...run, armCode: "another-version" } : run));
    const summary = summarizeArm("reference", halves);
    assert.deepEqual([summary.mixed, summary.armCodes.length], [true, 2]);
    assert.match(summary.note, /made by 2 versions of the arm/);
    assert.match(renderArmTable([summary], FROZEN), /\| reference \(mixed: not one measurement\) \|/);
  });

  test("the audit's swap: graders that always pass keep the set's pin, and are still not mistaken for the real ones", async () => {
    const reference = await runArm(BENCH, referenceArm);
    const real = await runArm(BENCH, hastyArm);
    // A changed checks file is another digest: here, the bench that carries it.
    const lenient = {
      ...BENCH,
      code: "a-checks-file-that-passes-everything",
      checks: Object.fromEntries(
        Object.keys(BENCH.checks).map((name) => [name, () => ({ pass: true, reason: "lenient" })]),
      ),
    };
    const swapped = await runArm(lenient, hastyArm);
    assert.equal(swapped.frozen, FROZEN, "the set's pin does not see it");
    assert.deepEqual([real.summary.delivered, swapped.summary.delivered], [0, 12], "the swap changes every verdict");
    assert.ok(
      swapped.runs.every((run) => run.gradedBy === lenient.code),
      "and every record names the code that gave it",
    );

    // Compared with runs graded by the real checks, nothing is decided.
    const verdict = judgePromotion({
      criteria: CRITERIA,
      pin: CRITERIA_PIN,
      families: FAMILIES,
      expected: frozenRunList(CASES),
      baseline: reference.runs,
      candidate: swapped.runs,
      sets: { baseline: FROZEN, candidate: FROZEN },
    });
    assert.equal(verdict.verdict, "undecided");
    assert.equal(verdict.identity.gradedBy, null);
    assert.match(
      verdict.thresholds.find((threshold) => threshold.name === "delivery")!.reason,
      /graded by 2 versions of the code/,
    );

    // A table of both says they do not add up.
    const table = renderArmTable([reference.summary, swapped.summary], FROZEN);
    assert.match(table, /Graded by 2 versions of the code/);
    const mixed = summarizeArm("mixed", [...reference.runs, ...swapped.runs]);
    assert.match(mixed.note, /graded by 2 versions of the code/);
  });

  test("one arm's runs made by two versions of it are not compared either", async () => {
    const reference = await runArm(BENCH, referenceArm);
    const halves: RunRecord[] = reference.runs.map((run, index) =>
      index % 2 ? { ...run, armCode: "another-version" } : run,
    );
    const verdict = judgePromotion({
      criteria: CRITERIA,
      pin: CRITERIA_PIN,
      families: FAMILIES,
      expected: frozenRunList(CASES),
      baseline: reference.runs,
      candidate: halves,
      sets: { baseline: FROZEN, candidate: FROZEN },
    });
    assert.equal(verdict.verdict, "undecided");
    assert.equal(verdict.identity.candidateArm, null);
    assert.match(
      verdict.thresholds.find((threshold) => threshold.name === "delivery")!.reason,
      /made by more than one version of it/,
    );
    const same = judgePromotion({
      criteria: CRITERIA,
      pin: CRITERIA_PIN,
      families: FAMILIES,
      expected: frozenRunList(CASES),
      baseline: reference.runs,
      candidate: reference.runs,
      sets: { baseline: FROZEN, candidate: FROZEN },
    });
    assert.deepEqual(same.identity, {
      gradedBy: BENCH_CODE,
      gradedWith: VERSION,
      baselineArm: referenceArm.code,
      candidateArm: referenceArm.code,
      regraded: 0,
    });
  });
});
