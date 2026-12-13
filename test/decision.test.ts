import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { decideJournal, explainDecision } from "../examples/city-outings/decision.js";

const fixture = readFileSync(
  new URL("../results/smoke-claude-opus-5-5-medium-2026-12-10.jsonl", import.meta.url),
  "utf8",
);

test("saved run passes delivery checks but the frozen rules block it with preference still unknown", async () => {
  const d = await decideJournal(fixture);
  assert.deepEqual([d.changed, d.runs, d.delivered, d.passedOutright, d.pendingReader], [0, 12, 12, 11, 1]);
  assert.deepEqual(
    [d.modelCalls, d.spendNanoUsd, d.uncertainNanoUsd, d.runsWithUnnecessaryQuestions],
    [54, 773196000, 0, 2],
  );
  assert.equal(d.decision.verdict, "blocked");
  const message = explainDecision(d.decision);
  assert.match(message, /BLOCKED against the scripted reference/);
  assert.match(message, /fail \| unneeded_questions \| 2 of 12/);
  assert.match(message, /not_comparable \| judged_preference/);
});

test("the example refuses invalid or torn records instead of claiming a clean comparison", async () => {
  await assert.rejects(decideJournal(""));
  await assert.rejects(decideJournal("not a journal\n"));
  await assert.rejects(decideJournal(fixture + '{"partial":'));
});

test("the inspection exit code reports CLI success unless explicitly enforcing a decision", () => {
  const invoke = (...flags: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", "examples/city-outings/inspect.ts", ...flags], {
      encoding: "utf8",
    });
  const read = invoke("--json");
  assert.equal(read.status, 0, read.stderr);
  assert.equal(JSON.parse(read.stdout).decision.verdict, "blocked");
  const gated = invoke("--enforce");
  assert.equal(gated.status, 3, gated.stderr);
  assert.match(gated.stdout, /BLOCKED/);
  assert.equal(invoke("--nonexistent").status, 2);
});
