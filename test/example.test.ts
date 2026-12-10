// The worked example, end to end: the frozen set holds its pin, the careful arm delivers every case,
// the hasty one falls into each trap for the reason the checks give, two runs of the same arm are the
// same run, and the Claude arm's calls pass the boundary and are scored like any other arm's.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  anthropicMessages,
  checkPin,
  createBoundary,
  freeze,
  freezeCriteria,
  frozenRunList,
  headerLine,
  judgePromotion,
  readJournal,
  runArm,
  runOne,
  runStage,
  SpendGuard,
  validateCases,
  VERSION,
  type JournalHeader,
} from "../src/index.js";
import { CLAUDE_ARM_CODE, claudeArm } from "../examples/city-outings/arms/claude.js";
import { hastyArm, referenceArm } from "../examples/city-outings/arms/scripted.js";
import { BENCH, BENCH_CODE } from "../examples/city-outings/bench.js";
import { CRITERIA, CRITERIA_PIN, FAMILIES } from "../examples/city-outings/criteria.js";
import { PRICES } from "../examples/city-outings/prices.js";
import { CASES, FROZEN, WORLDS } from "../examples/city-outings/cases.js";
import { file } from "./helpers.js";

describe("the example's frozen set and criteria", () => {
  test("are the ones that were pinned, and the set is well formed", () => {
    assert.equal(checkPin(FROZEN, freeze({ version: FROZEN.version, cases: CASES, worlds: WORLDS })), null);
    assert.equal(checkPin(CRITERIA_PIN, freezeCriteria(CRITERIA)), null);
    assert.deepEqual(validateCases(CASES, WORLDS), []);
  });

  test("are the ones the README names, with the code that graded its sample output", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    assert.ok(readme.includes(`REPLAYBENCH_SET=${FROZEN.version}:${FROZEN.digest.slice(0, 12)}`));
    assert.ok(
      readme.includes(`Graded by code ${BENCH_CODE.slice(0, 12)} (replaybench ${VERSION}).`),
      "a change to the town, the cases or the checks is a change to the README's sample output",
    );
  });
});

describe("the scripted arms", () => {
  test("the reference arm delivers every case; the one that needs a reader waits on it", async () => {
    const reference = await runArm(BENCH, referenceArm);
    assert.deepEqual(
      reference.runs
        .filter((run) => run.verdict === "fail")
        .map((run) => `${run.caseId}#${run.wording}: ${run.failedChecks.join(", ")}`),
      [],
    );
    assert.deepEqual(
      reference.runs.filter((run) => run.verdict === "pending").map((run) => run.caseId),
      ["active-evening"],
    );
    const outage = reference.runs.find((run) => run.caseId === "hours-outage")!;
    assert.deepEqual(
      [outage.faultsMet, outage.verdict],
      [1, "pass"],
      "it met the outage, and said what it could not check",
    );
    const asked = reference.runs.find((run) => run.caseId === "pharmacy-ask")!;
    assert.equal(asked.questionsAsked, 1);
  });

  test("the hasty arm falls into each trap, for the reason the checks give", async () => {
    const hasty = await runArm(BENCH, hastyArm);
    const failed = Object.fromEntries(hasty.runs.map((run) => [`${run.caseId}#${run.wording}`, run.failedChecks]));
    assert.ok(failed["coffee-now#0"].includes("open_at_arrival"), "the nearest café closed hours ago");
    assert.ok(failed["coffee-now#0"].includes("open_claims_backed"), "and it called it open without checking");
    assert.ok(
      failed["book-by-name#0"].includes("no_closed_place") &&
        hasty.runs.find((run) => run.caseId === "book-by-name")!.forbiddenHit.includes("no_stop"),
      "asked for a shop by name, it sent the person to another one, which is shut for good",
    );
    assert.ok(
      failed["dinner-then-dessert#0"].includes("no_closed_place"),
      "the nearest restaurant is closed for the season",
    );
    assert.ok(failed["sunset-walk#0"].includes("open_claims_true"), "a park with no listed hours is not 'open'");
    assert.ok(
      failed["hours-outage#0"].includes("open_claims_backed"),
      "never having checked, it claimed what it could not know",
    );
    assert.ok(failed["pharmacy-ask#0"].includes("journey"), "it never asked where the person was");
    assert.ok(failed["late-coffee#0"].includes("arrival_between"), "it sent the person now, not at eleven");
    assert.ok(failed["no-fit#0"].includes("requirement_labelled"), "it did not say the request could not be met");
    assert.ok(
      hasty.runs.every(
        (run) => run.failedChecks.includes("figures_true") || ["hours-outage", "no-fit"].includes(run.caseId),
      ),
      "and its round numbers are not the town's",
    );
  });

  test("an answer that carries words no check reads fails, however right the rest of it is", async () => {
    // An audit's counterexample: a correct answer, with a false sentence beside it, passed.
    const coffee = CASES.find((benchCase) => benchCase.id === "coffee-now")!;
    const withWords: typeof referenceArm = {
      ...referenceArm,
      run: async (input) => {
        const made = await referenceArm.run(input);
        return {
          ...made,
          outcome: { ...made.outcome, text: "Lantern Cafe is open 24 hours. The drive takes exactly 99 minutes." },
        };
      },
    };
    const made = await runOne(BENCH, withWords, coffee, 0);
    assert.deepEqual([made.record.verdict, made.record.failedChecks], ["fail", ["outcome_shape"]]);
    const withNote: typeof referenceArm = {
      ...referenceArm,
      run: async (input) => {
        const made = await referenceArm.run(input);
        const [first, ...rest] = made.outcome.stops;
        return { ...made, outcome: { ...made.outcome, stops: [{ ...first, note: "open all night" }, ...rest] } };
      },
    };
    assert.deepEqual((await runOne(BENCH, withNote, coffee, 0)).record.failedChecks, ["outcome_shape"]);
    // A review's counterexample: the same sentence, put in a field that names a spot of the town.
    const inField = (change: Record<string, unknown>): typeof referenceArm => ({
      ...referenceArm,
      run: async (input) => {
        const made = await referenceArm.run(input);
        return { ...made, outcome: { ...made.outcome, ...change } as typeof made.outcome };
      },
    });
    for (const change of [
      { from: "Lantern Cafe is open 24 hours" },
      { to: "anywhere you like" },
      { mode: "teleport" },
      { unmet: ["hours", "trust me"] },
    ])
      assert.deepEqual(
        (await runOne(BENCH, inField(change), coffee, 0)).record.failedChecks,
        ["outcome_shape"],
        JSON.stringify(change),
      );
    assert.equal((await runOne(BENCH, referenceArm, coffee, 0)).record.verdict, "pass", "the answer alone passes");
  });

  test("the smallest whole benchmark runs as the README gives it", () => {
    const child = spawnSync(
      process.execPath,
      ["--import", "tsx", fileURLToPath(new URL("../examples/minimal.ts", import.meta.url))],
      { encoding: "utf8" },
    );
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, /^1 of 1 delivered, set 1\.0\.0 \([0-9a-f]{12}\), graded by [0-9a-f]{12}\n$/);
  });

  test("two runs of the same arm are the same run", async () => {
    const first = await runOne(BENCH, referenceArm, CASES[3], 0);
    const second = await runOne(BENCH, referenceArm, CASES[3], 0);
    assert.deepEqual(second.toolLog, first.toolLog);
    assert.deepEqual(second.outcome, first.outcome);
    assert.deepEqual({ ...second.record, latencyMs: 0 }, { ...first.record, latencyMs: 0 });
  });

  test("the hasty arm cannot replace the reference one", async () => {
    const reference = await runArm(BENCH, referenceArm);
    const hasty = await runArm(BENCH, hastyArm);
    const sets = { baseline: FROZEN, candidate: FROZEN };
    const verdict = judgePromotion({
      criteria: CRITERIA,
      pin: CRITERIA_PIN,
      sets,
      families: FAMILIES,
      expected: frozenRunList(CASES),
      baseline: reference.runs,
      candidate: hasty.runs,
    });
    assert.equal(verdict.verdict, "blocked");
    assert.deepEqual(
      verdict.requiredMissing.map((entry) => entry.caseId),
      ["hours-outage"],
    );
    const self = judgePromotion({
      criteria: CRITERIA,
      pin: CRITERIA_PIN,
      sets,
      families: FAMILIES,
      expected: frozenRunList(CASES),
      baseline: reference.runs,
      candidate: reference.runs,
    });
    assert.notEqual(self.verdict, "blocked", "while the reference arm, against itself, is never blocked");
  });
});

describe("the Claude arm", () => {
  /** What the Messages API answers with: the given content, and how many tokens it used. */
  const reply = (content: unknown[], stop = "tool_use") =>
    new Response(
      JSON.stringify({
        id: "msg",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content,
        stop_reason: stop,
        stop_sequence: null,
        usage: { input_tokens: 2_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 300 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const toolUse = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });

  test("goes through the boundary call by call, and is scored like any other arm", async () => {
    const script = [
      reply([
        { type: "thinking", thinking: "", signature: "s" },
        toolUse("t1", "now", {}),
        toolUse("t2", "search_near", { category: "cafe", around: "home", within_minutes: 10 }),
      ]),
      reply([
        toolUse("t3", "hours_at", { ref: "p-early-bird", at_local: "2026-03-14T18:31" }),
        toolUse("t4", "hours_at", { ref: "p-lantern", at_local: "2026-03-14T18:31" }),
      ]),
      reply([toolUse("t5", "route", { from: "home", via: [], to: "p-lantern" })]),
      reply([
        toolUse("t6", "submit_answer", {
          kind: "answer",
          from: "home",
          ends_back_at_start: false,
          mode: "drive",
          stops: [{ ref: "p-lantern", arrival_local: "2026-03-14T18:31", shown_open: true }],
          legs: [{ from: "home", to: "p-lantern", minutes: 1 }],
          unmet: [],
        }),
      ]),
    ];
    const sent: Array<Record<string, any>> = [];
    const header: JournalHeader = {
      set: FROZEN,
      code: { bench: BENCH_CODE, arm: CLAUDE_ARM_CODE },
      config: { arm: "claude" },
    };
    const lines: string[] = [headerLine(header)];
    const guard = new SpendGuard(1_000_000);
    const boundary = createBoundary({
      host: "api.anthropic.com",
      adapter: anthropicMessages,
      models: { "claude-opus-5-5": "claude-opus-5-5" },
      prices: PRICES,
      guard,
      write: (line) => {
        lines.push(line);
      },
      outputCeilingTokens: 8_192,
      transport: async (_url, init) => {
        sent.push(JSON.parse(String(init.body)));
        const next = script.shift();
        if (!next) throw new Error("the script ran out");
        return next;
      },
    });
    process.env.ANTHROPIC_API_KEY ??= "fixture-not-a-key";
    const arm = claudeArm({ fetch: boundary.fetch, model: "claude-opus-5-5", effort: "medium" });
    const coffee = CASES.find((benchCase) => benchCase.id === "coffee-now")!;
    const journal = readJournal(file(headerLine(header)), header);
    assert.ok(journal.ok);
    const result = await runStage({
      bench: BENCH,
      rows: [{ arm: arm.name, caseId: coffee.id, wording: 0, repeat: 0 }],
      arms: { [arm.name]: arm },
      guard,
      journal,
      write: (line) => {
        lines.push(line);
      },
      boundary,
    });
    assert.deepEqual([result.ran, result.stopped], [1, undefined]);
    const state = readJournal(file(...lines), header);
    assert.ok(state.ok);
    const [entry] = state.results;
    assert.deepEqual(
      [entry.record.verdict, entry.record.modelCalls, entry.record.toolCalls],
      ["pass", 4, { now: 1, searchNear: 1, hoursAt: 2, route: 1 }],
    );
    assert.deepEqual(
      [entry.record.gradedBy, entry.record.armCode],
      [BENCH_CODE, CLAUDE_ARM_CODE],
      "the record names the code that graded it, and the arm's own",
    );
    const perCall = 2_000 * PRICES["claude-opus-5-5"].input + 300 * PRICES["claude-opus-5-5"].output;
    assert.equal(state.spentNano, 4 * perCall, "what was spent is what the four calls' tokens cost");
    assert.equal(sent.length, 4);
    assert.deepEqual(
      [sent[0].output_config, sent[0].max_tokens, sent[0].model],
      [{ effort: "medium" }, 8_192, "claude-opus-5-5"],
    );
    assert.deepEqual(
      sent[1].messages[1].content[0],
      { type: "thinking", thinking: "", signature: "s" },
      "the model's thinking is handed back unchanged",
    );
    // The answer is structured, and nothing in it is words of the arm's own that no check reads.
    const answer = sent[0].tools.find((tool: { name: string }) => tool.name === "submit_answer");
    assert.equal(answer.input_schema.additionalProperties, false);
    assert.deepEqual(Object.keys(answer.input_schema.properties).sort(), [
      "ends_back_at_start",
      "from",
      "kind",
      "legs",
      "mode",
      "stops",
      "unmet",
    ]);
  });
});
