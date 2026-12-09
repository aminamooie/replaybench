// What stands between a benchmark and a paid run: a go-ahead for one exact frozen set, and room under
// the cap it gives, held call by call.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readAuthorization, setName, SpendGuard } from "../src/index.js";

const SET = { version: "1.2.0", digest: "0123456789abcdef0123" };
const WANTED = setName(SET);

describe("the go-ahead", () => {
  test("is a cap in dollars, for this exact set", () => {
    const read = (env: Record<string, string>) => readAuthorization(env, SET);
    const nothing = read({});
    assert.ok(!nothing.ok && /go-ahead/.test(nothing.reason), "with nothing set, a paid run is refused");
    assert.equal(read({ REPLAYBENCH_CAP_USD: "5" }).ok, false, "a cap alone is not a go-ahead: it has to name its set");
    assert.equal(read({ REPLAYBENCH_SET: WANTED }).ok, false, "and a set alone has no cap");
    assert.equal(
      read({ REPLAYBENCH_CAP_USD: "5", REPLAYBENCH_SET: "1.2.0:ffffffffffff" }).ok,
      false,
      "a go-ahead for another set does not carry over",
    );
    assert.equal(
      read({ REPLAYBENCH_CAP_USD: "5", REPLAYBENCH_SET: `1.1.0:${SET.digest.slice(0, 12)}` }).ok,
      false,
      "nor one for another version",
    );
    assert.equal(read({ REPLAYBENCH_CAP_USD: "five", REPLAYBENCH_SET: WANTED }).ok, false, "a cap has to be dollars");
    assert.equal(read({ REPLAYBENCH_CAP_USD: "0", REPLAYBENCH_SET: WANTED }).ok, false, "and above zero");
    assert.equal(
      read({ REPLAYBENCH_CAP_USD: "201", REPLAYBENCH_SET: WANTED }).ok,
      false,
      "a cap above the ceiling in the code is a slip of the finger, not a go-ahead",
    );
    assert.deepEqual(
      read({ REPLAYBENCH_CAP_USD: "12.5", REPLAYBENCH_SET: WANTED }),
      { ok: true, capMicrousd: 12_500_000 },
      "dollars and cents are read exactly",
    );
    assert.deepEqual(
      readAuthorization({ CAP: "300", SET: WANTED }, SET, { capVariable: "CAP", setVariable: "SET", ceilingUsd: 500 }),
      { ok: true, capMicrousd: 300_000_000 },
      "the names and the ceiling are the operator's to set",
    );
  });
});

describe("a run", () => {
  test("is admitted only on room for its worst case, and counted at what it cost", () => {
    const guard = new SpendGuard(1_000_000);
    assert.deepEqual(guard.admit(400_000), { admitted: true });
    guard.settle({ costMicrousd: 250_000, unpricedCalls: 0 });
    assert.equal(guard.spentMicrousd, 250_000, "what it really cost is what is counted");
    assert.deepEqual(guard.admit(750_000), { admitted: true }, "a run that would land exactly on the cap is admitted");
    const refused = guard.admit(750_001);
    assert.ok(
      !refused.admitted && refused.reason === "cap_reached" && /USD 0.75 is left/.test(refused.detail),
      "one micro-dollar more is refused, and the refusal says what was left",
    );
  });

  test("that cost more than its worst case is counted in full, and the overrun is counted", () => {
    const guard = new SpendGuard(1_000_000);
    guard.admit(100_000);
    guard.settle({ costMicrousd: 300_000, unpricedCalls: 0 });
    assert.deepEqual([guard.spentMicrousd, guard.overWorstCase], [300_000, 1]);
  });

  test("with a call nobody could price stops everything", () => {
    const guard = new SpendGuard(1_000_000);
    guard.admit(100_000);
    guard.settle({ costMicrousd: 10_000, unpricedCalls: 1 });
    const next = guard.admit(1);
    assert.ok(!next.admitted && next.reason === "unpriced_spend");
  });

  test("spend from earlier sessions is part of the same cap, and is never rounded down into room", () => {
    assert.equal(new SpendGuard(1_000_000, 900_000).admit(200_000).admitted, false);
    assert.throws(() => new SpendGuard(0));
    // A cap of 1,000 micro-dollars, and 999.001 micro-dollars (999,001 nano-dollars) already spent.
    const resumed = SpendGuard.resumed(1_000, 999_001);
    assert.deepEqual(
      [resumed.spentMicrousd, resumed.remainingMicrousd],
      [1_000, 0],
      "a spend read back from the journal is rounded against the reader",
    );
  });
});

describe("a call", () => {
  test("is held before it is sent, and what it cost replaces what was held", async () => {
    const guard = new SpendGuard(1_000);
    assert.deepEqual(await guard.reserve(600_000), { ok: true });
    assert.deepEqual(
      [guard.spentMicrousd, guard.outstandingMicrousd, guard.remainingMicrousd],
      [0, 600, 400],
      "what is held is not spent, and is not available either",
    );
    guard.settleCall(600_000, 200_000);
    assert.deepEqual([guard.spentMicrousd, guard.outstandingMicrousd], [200, 0]);
    assert.deepEqual(await guard.reserve(800_000), { ok: true }, "a call that would land exactly on the cap is held");
    guard.settleCall(800_000, 0);
    assert.deepEqual(
      await guard.reserve(800_001),
      { ok: false, why: "cap_reached" },
      "one that could take the spend over the cap is refused",
    );
    assert.equal(guard.refusedCalls, 1);
  });

  test("that does not fit beside the calls in flight waits for them; one that no longer fits at all is refused", async () => {
    const guard = new SpendGuard(1_000);
    await guard.reserve(700_000);
    let answered: unknown = null;
    const waiting = guard.reserve(500_000).then((answer) => {
      answered = answer;
      return answer;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(answered, null, "it waits");
    assert.equal(guard.admit(400).admitted, false, "and no run is admitted into room that is held");
    assert.equal(guard.admit(300).admitted, true, "though one that fits beside it is");
    guard.settleCall(700_000, 300_000);
    assert.deepEqual(await waiting, { ok: true }, "it is held once what was in flight has returned");
    const tight = new SpendGuard(1_000);
    await tight.reserve(700_000);
    const hopeless = tight.reserve(500_000);
    tight.settleCall(700_000, 600_000);
    assert.deepEqual(await hopeless, { ok: false, why: "cap_reached" });
  });

  test("whose request is cancelled while it waits is not sent, and holds nothing", async () => {
    const guard = new SpendGuard(1_000);
    await guard.reserve(700_000);
    const gone = new AbortController();
    const waiting = guard.reserve(500_000, gone.signal);
    gone.abort();
    assert.deepEqual(await waiting, { ok: false, why: "aborted" });
    guard.settleCall(700_000, 0);
    assert.equal(guard.outstandingMicrousd, 0);
  });

  test("two hundred overlapping calls: spent and held never add up to more than the cap", async () => {
    const cap = 50_000;
    const guard = new SpendGuard(cap);
    let worst = 0;
    const one = async (index: number) => {
      const held = 400_000 + (index % 7) * 50_000;
      const answer = await guard.reserve(held);
      if (!answer.ok) return "refused";
      worst = Math.max(worst, guard.spentMicrousd + guard.outstandingMicrousd);
      await new Promise((resolve) => setTimeout(resolve, index % 3));
      guard.settleCall(held, Math.floor(held * 0.6));
      return "sent";
    };
    const outcomes = await Promise.all(Array.from({ length: 200 }, (_, index) => one(index)));
    assert.ok(worst <= cap && guard.spentMicrousd <= cap && guard.outstandingMicrousd === 0);
    assert.ok(outcomes.includes("refused") && outcomes.includes("sent"));
  });

  test("that cost more than was held for it is counted in full, and nothing more is sent", async () => {
    const guard = new SpendGuard(10_000);
    await guard.reserve(1_000_000);
    guard.settleCall(1_000_000, 1_500_000);
    assert.deepEqual([guard.spentMicrousd, guard.stopped], [1_500, "bound_exceeded"]);
    assert.deepEqual(await guard.reserve(1), { ok: false, why: "bound_exceeded" });
  });
});
