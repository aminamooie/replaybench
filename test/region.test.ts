// Inference kept to a region. A workspace can keep inference to the US by default, whatever a request
// says, and Anthropic bills that at 1.1 times every rate. With the region on the price table, the call is
// held at the dearer rate and settled at the rate of the region its answer reports; a region not on the
// table still stops everything, and a request that asks for one is not sent.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { anthropicMessages, validatePrices, type PriceTable } from "../src/index.js";
import { KEY, outcomeOf, PRICES, setUp } from "./helpers.js";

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

  test("a multiplier that is not a number above zero is refused", () => {
    for (const factor of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      assert.match(
        validatePrices({ m: { input: 1, cachedInput: 1, cacheWrite: 1, output: 1, regions: { us: factor } } }).join(),
        /multiplier for the "us" region/,
      );
  });
});
