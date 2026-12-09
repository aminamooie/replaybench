// The small pieces: canonical JSON and its digest, prices, a world's session, checks, and the frozen set.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  checkPin,
  checkSourceLedger,
  costNanoUsd,
  digestOf,
  freeze,
  openSession,
  perMillion,
  priceFor,
  refsIn,
  scoreCase,
  stableJson,
  UnknownCheckError,
  validateCases,
  validatePrices,
  WorldError,
  type CheckRegistry,
} from "../src/index.js";

describe("canonical JSON", () => {
  test("names the data, not the order its keys were written in", () => {
    assert.equal(
      stableJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: 2 } }),
      '{"a":{"c":2,"d":[3,{"y":2,"z":1}]},"b":1}',
    );
    assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
    assert.notEqual(digestOf([1, 2]), digestOf([2, 1]), "an array's order is data");
  });
});

describe("prices", () => {
  const table = {
    "model-a": {
      input: perMillion(2),
      cachedInput: perMillion(0.1),
      cacheWrite: perMillion(2.5),
      output: perMillion(10),
    },
  };
  test("are nano-dollars per token, found by exact id or a date suffix and nothing else", () => {
    assert.deepEqual([perMillion(2), perMillion(0.1), perMillion(0.125)], [2_000, 100, 125]);
    assert.equal(priceFor(table, "model-a-2026-01-31")?.key, "model-a");
    assert.equal(priceFor(table, "model-a-mini"), undefined, "a sibling is never priced as its sibling");
    assert.equal(priceFor(table, undefined), undefined);
  });
  test("price cached input, cache writes and output apart", () => {
    assert.equal(
      costNanoUsd(table["model-a"], { inputTotal: 1_000, inputCacheRead: 600, inputCacheWrite: 100, outputTotal: 50 }),
      300 * 2_000 + 600 * 100 + 100 * 2_500 + 50 * 10_000,
    );
  });
  test("are checked: whole, non-negative, and a dearer rate that is dearer", () => {
    assert.deepEqual(validatePrices(table), []);
    assert.equal(validatePrices({ x: { input: 1.5, cachedInput: 0, cacheWrite: 0, output: -1 } }).length, 2);
    assert.equal(
      validatePrices({
        x: {
          input: 2,
          cachedInput: 1,
          cacheWrite: 2,
          output: 4,
          above: { inputTokens: 10, input: 1, cachedInput: 1, cacheWrite: 2, output: 4 },
        },
      }).length,
      1,
    );
  });
});

describe("a session", () => {
  type W = { places: Array<{ ref: string; open: boolean }> };
  const world: W = {
    places: [
      { ref: "p1", open: true },
      { ref: "p2", open: false },
    ],
  };
  const tools = {
    search: (w: W, _asked: { text: string }) => ({
      status: "ok",
      results: w.places.map((place) => ({ ref: place.ref })),
    }),
    hours: (w: W, asked: { ref: string }) => ({
      status: "ok",
      ref: asked.ref,
      open: w.places.find((place) => place.ref === asked.ref)?.open ?? false,
    }),
    broken: (_w: W, _asked: object) => ({ nothing: true }) as unknown as { status: string },
  };
  test("keeps the world's record of the run: what was asked, what answered, and the refs handed out", () => {
    const session = openSession(world, tools);
    const found = session.tools.search({ text: "x" });
    session.tools.hours({ ref: "p2" });
    assert.deepEqual(
      session.log.map((call) => [call.tool, call.status, call.refs]),
      [
        ["search", "ok", ["p1", "p2"]],
        ["hours", "ok", ["p2"]],
      ],
    );
    assert.deepEqual(session.returnedRefs(), ["p1", "p2"]);
    assert.deepEqual(session.callsByTool(), { search: 1, hours: 1 });
    (found as { results: Array<{ ref: string }> }).results[0].ref = "changed by the arm";
    assert.deepEqual(session.log[0].refs, ["p1", "p2"], "nothing an arm does to its copy changes the world's record");
    assert.equal(world.places[0].ref, "p1", "or the world");
  });
  test("plants a fault on a tool's nth call, or for the whole run, and counts it as met", () => {
    const once = openSession(world, tools, { faults: [{ id: "f1", tool: "hours", call: 2, reason: "down" }] });
    assert.equal(once.tools.hours({ ref: "p1" }).status, "ok");
    assert.deepEqual(once.tools.hours({ ref: "p1" }), { status: "unavailable", reason: "down" });
    assert.equal(once.tools.hours({ ref: "p1" }).status, "ok");
    assert.deepEqual([once.faultsMet(), once.log[1].fault], [["f1"], "f1"]);
    const outage = openSession(world, tools, { faults: [{ id: "f2", tool: "search", call: "every", reason: "down" }] });
    assert.equal(outage.tools.search({ text: "x" }).status, "unavailable");
    assert.equal(outage.tools.search({ text: "y" }).status, "unavailable");
    assert.deepEqual(outage.returnedRefs(), [], "a planted failure hands out nothing");
  });
  test("stops loudly on a tool that breaks its contract", () => {
    const session = openSession(world, tools);
    assert.throws(() => session.tools.broken({}), WorldError);
  });
  test("can be told which refs an answer hands out", () => {
    const session = openSession(world, tools, { refsOf: (tool, answer) => (tool === "search" ? refsIn(answer) : []) });
    session.tools.hours({ ref: "p-invented" });
    assert.deepEqual(session.returnedRefs(), [], "an hours check that echoes a ref does not hand it out");
  });
});

describe("checks", () => {
  type C = { value: number };
  const registry: CheckRegistry<C> = {
    at_least: (spec, context) => ({ pass: context.value >= (spec.min as number), reason: `value ${context.value}` }),
    safe: () => ({ pending: "needs the safety reader" }),
  };
  test("a case passes when every expectation holds and nothing forbidden happened", () => {
    assert.equal(
      scoreCase({ id: "c", expect: [{ check: "at_least", min: 1 }] }, { value: 2 }, registry).verdict,
      "pass",
    );
    const forbidden = scoreCase(
      { id: "c", expect: [{ check: "at_least", min: 1 }], forbid: [{ check: "at_least", min: 5 }] },
      { value: 2 },
      registry,
    );
    assert.deepEqual([forbidden.verdict, forbidden.forbiddenHit.map((result) => result.check)], ["fail", ["at_least"]]);
  });
  test("a reader's check leaves the case pending, never passed; a failure outranks it", () => {
    assert.equal(
      scoreCase(
        {
          id: "c",
          expect: [
            { check: "at_least", min: 1 },
            { check: "judge", rubric: "usefulness" },
          ],
        },
        { value: 2 },
        registry,
      ).verdict,
      "pending",
    );
    assert.equal(
      scoreCase({ id: "c", expect: [{ check: "safe" }, { check: "at_least", min: 3 }] }, { value: 2 }, registry)
        .verdict,
      "fail",
    );
  });
  test("a check nobody registered is a broken case, not a failed run", () => {
    assert.throws(() => scoreCase({ id: "c", expect: [{ check: "typo" }] }, { value: 1 }, registry), UnknownCheckError);
  });
});

describe("the frozen set", () => {
  const cases = [
    { id: "case-b", request: "b", world: "w1", expect: [{ check: "x" }] },
    { id: "case-a", request: "a", paraphrases: ["a, again"], world: "w1", expect: [{ check: "x" }] },
  ];
  const worlds = { w1: { places: 1 }, unused: { places: 2 } };
  test("is named by a digest over its version, its cases and the worlds they use", () => {
    const frozen = freeze({ version: "1.0.0", cases, worlds });
    assert.equal(
      frozen.digest,
      freeze({ version: "1.0.0", cases: [...cases].reverse(), worlds }).digest,
      "the order cases are listed in is not part of it",
    );
    assert.equal(
      frozen.digest,
      freeze({ version: "1.0.0", cases, worlds: { w1: { places: 1 } } }).digest,
      "a world no case uses is not part of it",
    );
    assert.notEqual(
      frozen.digest,
      freeze({ version: "1.0.0", cases: [{ ...cases[0], request: "b!" }, cases[1]], worlds }).digest,
      "a changed request moves it",
    );
    assert.notEqual(
      frozen.digest,
      freeze({ version: "1.0.0", cases, worlds: { w1: { places: 9 } } }).digest,
      "and so does a changed world",
    );
    assert.notEqual(frozen.digest, freeze({ version: "1.0.1", cases, worlds }).digest, "and the version");
  });
  test("is checked against its pin", () => {
    const frozen = freeze({ version: "1.0.0", cases, worlds });
    assert.equal(checkPin(frozen, frozen), null);
    assert.match(String(checkPin(frozen, { ...frozen, digest: "f".repeat(64) })), /never edited/);
    assert.match(String(checkPin(frozen, { ...frozen, version: "1.0.1" })), /Move the pin and the version together/);
  });
  test("is well formed: unique ids, distinct wordings, a world, something to expect, questions bounded", () => {
    assert.deepEqual(validateCases(cases, worlds), []);
    const problems = validateCases(
      [
        { id: "Bad Id", request: "", paraphrases: ["x", "x"], world: "nowhere", expect: [] },
        { id: "ask", request: "where?", world: "w1", expect: [{ check: "x" }], necessaryQuestions: 1 },
      ],
      worlds,
    );
    assert.equal(problems.length, 6);
  });
  test("keeps a ledger of what became of every item of an earlier harness", () => {
    const rows = [
      { file: "old.ts", list: "ASKS", item: "1", fate: "case" as const, caseId: "case-a" },
      {
        file: "old.ts",
        list: "ASKS",
        item: "2",
        fate: "not_carried" as const,
        why: "measures the provider, not an answer",
      },
    ];
    assert.deepEqual(checkSourceLedger(rows, ["case-a", "case-b"]), []);
    assert.equal(
      checkSourceLedger(
        [
          ...rows,
          { ...rows[0] },
          { file: "old.ts", list: "ASKS", item: "3", fate: "not_carried" },
          { file: "old.ts", list: "ASKS", item: "4", fate: "case", caseId: "gone" },
        ],
        ["case-a"],
      ).length,
      3,
    );
  });
});
