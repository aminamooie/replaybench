// The committed run (results/). Its journal reads whole, and today's checks grade it the same once
// every recorded tool call is made again. The README's table, spend and cap are the journal's own: a
// change to the checks, the town or the README that no longer matches the run fails here.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  finishedRecords,
  readJournal,
  regrade,
  renderArmTable,
  runArm,
  sameData,
  SpendGuard,
  summarizeArm,
} from "../src/index.js";
import { referenceArm } from "../examples/city-outings/arms/scripted.js";
import { BENCH } from "../examples/city-outings/bench.js";
import { FROZEN } from "../examples/city-outings/cases.js";

const SMOKE = "smoke-claude-opus-5-5-medium-2026-12-10.jsonl";
const ARM = "claude:claude-opus-5-5";
const text = readFileSync(new URL(`../results/${SMOKE}`, import.meta.url), "utf8");
const lines = text
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line) as Record<string, unknown>);
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const exampleReadme = readFileSync(new URL("../examples/city-outings/README.md", import.meta.url), "utf8");
const read = () => {
  const journal = readJournal(text);
  assert.ok(journal.ok, journal.ok ? "" : journal.reason);
  return journal;
};
const dollars = (nano: number, places: number) => `$${(nano / 1e9).toFixed(places)}`;

/** What each run's calls cost, by run, and the most any one call was held at. */
function perRun(): { costs: Map<string, number>; dearestHold: number } {
  const keyOf = new Map<string, string>();
  const costs = new Map<string, number>();
  let dearestHold = 0;
  for (const line of lines) {
    if (line.t === "dispatch") {
      keyOf.set(String(line.id), String(line.key));
      dearestHold = Math.max(dearestHold, Number(line.reservedNano));
    }
    if (line.t === "settled") {
      const key = keyOf.get(String(line.id))!;
      costs.set(key, (costs.get(key) ?? 0) + Number(line.costNano));
    }
  }
  return { costs, dearestHold };
}

describe("the committed run", () => {
  test("is on the example's set, every run finished, every call settled and priced", () => {
    const journal = read();
    assert.ok(sameData(journal.header?.set, FROZEN));
    assert.equal(journal.results.length, 12);
    assert.deepEqual(journal.incomplete, []);
    assert.equal(journal.uncertainNano, 0);
    const sent = lines.filter((line) => line.t === "dispatch").map((line) => line.id);
    const settled = lines.filter((line) => line.t === "settled").map((line) => line.id);
    assert.deepEqual(settled.sort(), sent.sort());
  });

  test("is graded the same by today's checks, once every recorded tool call is made again", () => {
    const graded = regrade(BENCH, read());
    assert.ok(graded.ok, graded.ok ? "" : graded.reason);
    assert.equal(graded.runs.length, 12);
    assert.equal(
      graded.changed,
      0,
      "a check that grades the committed run differently has to be a new results section",
    );
  });

  test("is the table and the spend the README gives", async () => {
    const journal = read();
    const reference = await runArm(BENCH, referenceArm);
    const table = renderArmTable([reference.summary, summarizeArm(ARM, finishedRecords(journal, ARM))], FROZEN);
    assert.ok(readme.includes(table), `the README's table is not the journal's:\n${table}`);
    const calls = lines.filter((line) => line.t === "dispatch").length;
    assert.ok(readme.includes(`It spent **${dollars(journal.spentNano, 4)}**, over ${calls} model calls.`));
  });

  test("fits under the README's cap, which leaves room for twelve runs as dear as its dearest", async () => {
    const command = /^REPLAYBENCH_CAP_USD=(\d+(?:\.\d{1,2})?) .*$/m.exec(readme);
    assert.ok(command, "the README gives the paid command");
    assert.ok(exampleReadme.includes(command[0]), "the example's README gives the same command");
    const capUsd = Number(command[1]);

    // The run's own admissions, holds and charges, replayed in order through a guard at that cap.
    const guard = new SpendGuard(capUsd * 1e6);
    const held = new Map<string, number>();
    for (const line of lines) {
      if (line.t === "run") assert.ok(guard.admit(Number(line.admittedNano) / 1e3, "estimate").admitted);
      if (line.t === "dispatch") {
        const answer = await Promise.race([guard.reserve(Number(line.reservedNano)), Promise.resolve("waits")]);
        assert.deepEqual(answer, { ok: true });
        held.set(String(line.id), Number(line.reservedNano));
      }
      if (line.t === "settled") guard.settleCall(held.get(String(line.id))!, Number(line.costNano));
    }
    assert.equal(guard.refusedCalls, 0);

    // The basis the README gives for its cap.
    const { costs, dearestHold } = perRun();
    const dearestRun = Math.max(...costs.values());
    assert.ok(12 * dearestRun + dearestHold <= capUsd * 1e9);
    const spent = read().spentNano;
    assert.ok(
      readme.includes(
        `**The $${capUsd} here comes from the run below**, which spent ${dollars(spent, 2)}. It covers twelve runs as dear as that run's dearest\n  (${dollars(dearestRun, 2)}), plus the most one call was held at (${dollars(dearestHold, 2)}).`,
      ),
      "the README's basis for its cap is the run's own figures",
    );
  });
});
