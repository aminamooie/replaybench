// Inference kept to a region. A workspace can keep inference to the US by default, whatever a request
// says, and Anthropic bills that at 1.1 times every rate. With the region on the price table, the call is
// held at the dearer rate and settled at the rate of the region its answer reports; a region not on the
// table still stops everything, and a request that asks for one is not sent.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  anthropicMessages,
  finishedRecords,
  headerLine,
  judgePromotion,
  runStage,
  validatePrices,
  type Arm,
  type Bench,
  type PriceTable,
} from "../src/index.js";
import { file, HEADER, KEY, outcomeOf, PRICES, readOk, setUp } from "./helpers.js";

const REGIONAL: PriceTable = { "claude-test": { ...PRICES["claude-test"], regions: { us: 1.1 } } };
const C = PRICES["claude-test"];
const MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const anthropic = { adapter: anthropicMessages, host: "api.anthropic.com", models: { "claude-test": "claude-test" } };
const answered = (region?: string) => ({
  status: 200,
  body: {
    id: "m",
    model: "claude-test",
    content: [],
    stop_reason: "end_turn",
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      ...(region ? { inference_geo: region } : {}),
    },
  },
});
const request = (more: Record<string, unknown> = {}): [string, RequestInit] => [
  MESSAGES_URL,
  {
    method: "POST",
    body: JSON.stringify({
      model: "claude-test",
      max_tokens: 100,
      messages: [{ role: "user", content: "hi" }],
      ...more,
    }),
  },
];
const base = 10 * C.input + 5 * C.output;

describe("a region on the price table", () => {
  test("holds every call at the dearer rate, and settles it at the region its answer reports", async () => {
    const { boundary, guard, journal } = setUp([answered("us"), answered()], { ...anthropic, prices: REGIONAL });
    await boundary.run(KEY, () => boundary.fetch(...request()));
    await boundary.run("arm-a|other|0|1", () => boundary.fetch(...request()));
    const [us] = journal().runs.get(KEY)!.calls;
    const [standard] = journal().runs.get("arm-a|other|0|1")!.calls;
    assert.deepEqual([us.costNano, us.region, us.unpriced], [Math.ceil(base * 1.1), "us", undefined]);
    assert.deepEqual([standard.costNano, standard.region], [base, undefined], "the standard routing is the list price");
    assert.equal(us.reservedNano, standard.reservedNano, "the same request is held alike, wherever it runs");
    const flat = setUp([answered()], { ...anthropic, prices: PRICES });
    await flat.boundary.run(KEY, () => flat.boundary.fetch(...request()));
    assert.equal(us.reservedNano, Math.ceil(flat.journal().runs.get(KEY)!.calls[0].reservedNano * 1.1));
    assert.equal(guard.stopped, null);
  });

  test("a region not on the table still stops everything, and a request asking for one is not sent", async () => {
    const { boundary, guard, journal } = setUp([answered("eu")], { ...anthropic, prices: REGIONAL });
    await boundary.run(KEY, () => boundary.fetch(...request()));
    const [call] = journal().runs.get(KEY)!.calls;
    assert.deepEqual([call.costNano, call.unpriced, guard.stopped], [call.reservedNano, true, "unpriced_spend"]);

    const asking = setUp([answered("us"), answered()], { ...anthropic, prices: REGIONAL });
    assert.equal(
      await outcomeOf(() => asking.boundary.run(KEY, () => asking.boundary.fetch(...request({ inference_geo: "us" })))),
      "sent",
      "a region on the table may be asked for",
    );
    assert.equal(
      await outcomeOf(() => asking.boundary.run(KEY, () => asking.boundary.fetch(...request({ inference_geo: "eu" })))),
      "unpriced_tier",
    );
    assert.equal(
      await outcomeOf(() =>
        asking.boundary.run(KEY, () => asking.boundary.fetch(...request({ inference_geo: "global" }))),
      ),
      "sent",
      "and the standard routing always may",
    );
  });

  test("a call that asked for a region is settled at its rate, even when the answer leaves the region out", async () => {
    // A review's counterexample: the answer's silence was taken for the standard routing.
    const { boundary, journal } = setUp([answered()], { ...anthropic, prices: REGIONAL });
    await boundary.run(KEY, () => boundary.fetch(...request({ inference_geo: "us" })));
    const [call] = journal().runs.get(KEY)!.calls;
    assert.equal(call.costNano, Math.ceil(base * 1.1));
    assert.ok(call.costNano! <= call.reservedNano);

    // And a call that asked for nothing is settled at the region its answer reports, a cheaper one included.
    const discounted: PriceTable = { "claude-test": { ...PRICES["claude-test"], regions: { eu: 0.5 } } };
    const cheaper = setUp([answered("eu")], { ...anthropic, prices: discounted });
    await cheaper.boundary.run(KEY, () => cheaper.boundary.fetch(...request()));
    assert.equal(cheaper.journal().runs.get(KEY)!.calls[0].costNano, Math.ceil(base * 0.5));
  });

  test("a call nobody could price stays on the run's record, stops the stage, and keeps the gate from comparing cost", async () => {
    // A review's counterexample: the boundary stopped everything, and the run's record still said every call was priced.
    const { boundary, guard, lines } = setUp([answered("eu")], { ...anthropic, prices: REGIONAL });
    type O = { done: boolean };
    const tools = { noop: (_world: Record<string, never>, _asked: Record<string, never>) => ({ status: "ok" }) };
    const bench: Bench<Record<string, never>, typeof tools, O> = {
      frozen: HEADER.set,
      code: HEADER.code.bench,
      cases: [{ id: "case-a", request: "go", world: "w", expect: [{ check: "done" }] }],
      worlds: { w: {} },
      tools,
      checks: { done: (_spec, { outcome }) => ({ pass: outcome.done, reason: "done" }) },
      failedOutcome: () => ({ done: false }),
    };
    const arm: Arm<Record<string, never>, typeof tools, O> = {
      name: "arm-a",
      run: async () => {
        await boundary.fetch(...request());
        return { outcome: { done: true } };
      },
    };
    const result = await runStage({
      bench,
      rows: [{ arm: "arm-a", caseId: "case-a", wording: 0, repeat: 0 }],
      arms: { "arm-a": arm },
      guard,
      journal: readOk(file(headerLine(HEADER))),
      write: (line) => {
        lines.push(line);
      },
      boundary,
    });
    assert.equal(result.stopped?.reason, "unpriced_spend");
    assert.match(result.stopped!.detail, /prices on record do not cover/);
    const [record] = finishedRecords(readOk(file(...lines)));
    assert.equal(record.unpricedCalls, 1);
    const verdict = judgePromotion({
      criteria: {
        version: "1",
        status: "frozen",
        mandatoryChecks: [],
        deliveredRateMayTrailBy: 0,
        familyMayTrailByRuns: 0,
        familyFloors: {},
        unneededQuestionRunShareAtMost: 1,
        latencyMedianRatioAtMost: 100,
        latencyP95RatioAtMost: 100,
        costPerDeliveredRatioAtMost: 100,
        judgedPreferredOrTiedShareAtLeast: 0,
        requiredCases: [],
        notCompared: [],
      },
      pin: { version: "1", digest: "unpinned" },
      families: {},
      expected: [{ caseId: "case-a", wording: 0 }],
      baseline: [{ ...record, unpricedCalls: 0, costMicrousd: 1 }],
      candidate: [record],
      sets: { baseline: HEADER.set, candidate: HEADER.set },
    });
    assert.equal(
      verdict.thresholds.find((threshold) => threshold.name === "cost_per_delivered")?.verdict,
      "not_comparable",
    );
    assert.notEqual(verdict.verdict, "eligible");
  });

  test("a multiplier that is not a number above zero is refused", () => {
    for (const factor of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      assert.match(
        validatePrices({ m: { input: 1, cachedInput: 1, cacheWrite: 1, output: 1, regions: { us: factor } } }).join(),
        /multiplier for the "us" region/,
      );
  });
});
