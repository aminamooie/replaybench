// When a run whose calls pass the boundary may start. An audit's counterexample, kept here as a test:
// the example started each run only when a fixed $1 of the cap was free, so under the README's $2
// cap, twelve runs of $0.12 started only nine and stopped with $0.92 left. The cap is held call by
// call; a run needs room for one call to start, and no more. And the cap is a limit, not a promise to
// finish: when it runs out mid-run, the stage stops and says so, and with more room it goes on.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  createBoundary,
  finishedRecords,
  headerLine,
  openAIResponses,
  readJournal,
  runStage,
  SpendGuard,
  type Arm,
  type Bench,
  type JournalHeader,
  type JournalState,
  type PriceTable,
  type RunIdentity,
} from "../src/index.js";
import { file } from "./helpers.js";

type World = Record<string, never>;
const tools = { noop: (_world: World, _asked: Record<string, never>) => ({ status: "ok" }) };
type Tools = typeof tools;
type Outcome = { answered: boolean };

const bench: Bench<World, Tools, Outcome> = {
  frozen: { version: "1", digest: "admission" },
  code: "bench-admission",
  cases: [{ id: "c", request: "go", world: "w", expect: [{ check: "answered" }] }],
  worlds: { w: {} },
  tools,
  checks: { answered: (_spec, { outcome }) => ({ pass: outcome.answered, reason: "it answered" }) },
  failedOutcome: () => ({ answered: false }),
};
const HEADER: JournalHeader = { set: bench.frozen, code: { bench: bench.code, arm: null }, config: {} };
/** Twelve runs of one case. */
const ROWS: RunIdentity[] = Array.from({ length: 12 }, (_, repeat) => ({
  arm: "paid",
  caseId: "c",
  wording: 0,
  repeat,
}));

// $2 and $10 per million tokens: 10,000 tokens each way is USD 0.12 a call; 5,000 each way is USD 0.06.
const PRICES: PriceTable = { "model-a": { input: 2_000, cachedInput: 100, cacheWrite: 2_500, output: 10_000 } };
const CEILING = 16_000;
/** What one call is held at, at the least: the input margin and the whole output ceiling, at the dearest rates. */
const LEAST_CALL_NANO = 1_024 * 2_500 + CEILING * 10_000;
const URL_ = "https://fixture.example.com/v1/responses";

/** A paid stage over a journal kept in memory; each run makes `calls` calls of `tokens` tokens each way. */
function paidStage(capMicrousd: number, calls: number, tokens: number, before: string[] = []) {
  const lines = before.length ? [...before] : [headerLine(HEADER)];
  const state = readJournal(file(...lines), HEADER);
  assert.ok(state.ok);
  const guard = SpendGuard.resumed(capMicrousd, state.spentNano, state.stopped);
  let sent = 0;
  const boundary = createBoundary({
    host: "fixture.example.com",
    adapter: openAIResponses,
    models: { "deploy-a": "model-a" },
    prices: PRICES,
    guard,
    write: (line) => {
      lines.push(line);
    },
    outputCeilingTokens: CEILING,
    transport: async () => {
      sent += 1;
      return new Response(
        JSON.stringify({
          id: "r",
          model: "deploy-a",
          output: [],
          usage: {
            input_tokens: tokens,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: tokens,
            output_tokens_details: { reasoning_tokens: 0 },
          },
        }),
        { status: 200 },
      );
    },
  });
  const arm: Arm<World, Tools, Outcome> = {
    name: "paid",
    async run() {
      for (let call = 0; call < calls; call += 1)
        await boundary.fetch(URL_, {
          method: "POST",
          body: JSON.stringify({ model: "deploy-a", input: [{ role: "user", content: "go" }] }),
        });
      return { outcome: { answered: true } };
    },
  };
  return {
    lines,
    guard,
    sent: () => sent,
    run: (startEstimateMicrousd?: () => number) =>
      runStage({
        bench,
        rows: ROWS,
        arms: { paid: arm },
        guard,
        journal: state,
        write: (line) => {
          lines.push(line);
        },
        boundary,
        ...(startEstimateMicrousd ? { startEstimateMicrousd } : {}),
      }),
    read: (): JournalState => {
      const read = readJournal(file(...lines), HEADER);
      assert.ok(read.ok);
      return read;
    },
  };
}

describe("a run whose calls pass the boundary", () => {
  test("starts when one call fits: twelve runs of USD 0.12 all finish under a USD 2 cap", async () => {
    const stage = paidStage(2_000_000, 1, 10_000);
    const result = await stage.run();
    assert.deepEqual([result.ran, result.left, result.stopped], [12, 0, undefined]);
    assert.equal(stage.read().spentNano, 12 * 120_000_000, "and what was spent is what the twelve calls cost");

    // The fixed USD 1 the example used to start each run on, given as an estimate: nine start, and USD 0.92 is left.
    const fixed = paidStage(2_000_000, 1, 10_000);
    const before = await fixed.run(() => 1_000_000);
    assert.deepEqual([before.ran, before.stopped?.reason], [9, "cap_reached"]);
    assert.equal(fixed.guard.remainingMicrousd, 920_000);
  });

  test("is not started without room for one call, and the stage says how to go on", async () => {
    const stage = paidStage(100_000, 1, 10_000);
    const result = await stage.run();
    assert.deepEqual([result.ran, result.stopped?.reason, stage.sent()], [0, "cap_reached", 0]);
    assert.ok(LEAST_CALL_NANO > 100_000_000, "a call is held at more than the cap");
    assert.match(result.stopped!.detail, /least one call is held at/);
    assert.match(result.stopped!.detail, /larger cap/);
  });

  test("stops truthfully when the cap runs out mid-run, and with more room goes on, never paying twice", async () => {
    // Two calls of USD 0.06 a run. Under USD 0.56, three runs finish; the fourth starts, and its second call does not fit.
    const first = paidStage(560_000, 2, 5_000);
    const stopped = await first.run();
    assert.deepEqual([stopped.ran, stopped.stopped?.reason, stopped.stopped?.at], [4, "cap_reached", "paid|c|0|3"]);
    const cut = first.read();
    assert.deepEqual([cut.done.size, cut.incomplete], [3, ["paid|c|0|3"]]);
    assert.equal(cut.spentNano, 7 * 60_000_000, "seven calls were sent, and what they cost is what was spent");
    assert.ok(cut.spentNano <= 560_000_000, "within the cap");
    const record = cut.results.find((entry) => entry.incomplete)!.record;
    assert.equal(record.stoppedBy, "spend_cap", "the run the cap cut short is not counted as the model's failure");
    assert.equal(first.sent(), 7);

    // Started again with a larger cap: the three finished runs are not made again; the cut one is made from its start.
    const second = paidStage(2_000_000, 2, 5_000, first.lines);
    const went = await second.run();
    assert.deepEqual([went.alreadyDone, went.ran, went.left, went.stopped], [3, 9, 0, undefined]);
    assert.equal(second.sent(), 18, "nine runs of two calls, and nothing more");
    const done = second.read();
    assert.equal(done.done.size, 12);
    assert.equal(done.spentNano, 25 * 60_000_000, "every call that was ever sent, counted once");
    const records = finishedRecords(done, "paid");
    assert.equal(
      records.find((entry) => entry.caseId === "c" && entry.costMicrousd === 180_000)?.costMicrousd,
      180_000,
      "the run made twice carries what both attempts cost",
    );
    assert.equal(
      records.reduce((sum, entry) => sum + entry.costMicrousd, 0),
      1_500_000,
      "and the records add up to what the journal says was spent",
    );
  });
});

describe("the guard's admission", () => {
  test("refuses an amount that is not a number, instead of failing open", () => {
    const guard = new SpendGuard(1_000_000);
    assert.throws(() => guard.admit(Number.NaN), RangeError);
    assert.throws(() => guard.admit(-1, "estimate"), RangeError);
    assert.throws(() => guard.admit(Number.POSITIVE_INFINITY), RangeError);
  });

  test("counts a run over its worst case only when it was admitted on one", () => {
    const guard = new SpendGuard(1_000_000);
    guard.admit(1_000, "estimate");
    guard.settle({ costMicrousd: 5_000, unpricedCalls: 0 });
    assert.equal(guard.overWorstCase, 0, "an estimate is not a worst case");
    guard.admit(1_000, "worst_case");
    guard.settle({ costMicrousd: 5_000, unpricedCalls: 0 });
    assert.equal(guard.overWorstCase, 1);
  });
});
