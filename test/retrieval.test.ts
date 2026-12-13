import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { bench, cases, comparison, isCurrent, policy } from "../examples/retrieval/bench.js";
import { keys, notes } from "../examples/retrieval/corpus.js";
import { openSession, runOne } from "../src/index.js";

test("labels are independent of the ranker, grounded in the full archive and pinned", () => {
  assert.equal(bench.frozen.digest, "482e21ff5ef01921d8007a78627f42ce931b891546de99a9d0f39a609b85bbb2");
  assert.equal(cases.length, 18);
  assert.equal(new Set(notes.map((n) => n.ref)).size, notes.length);
  for (const [device, pair] of Object.entries(keys)) {
    for (const [i, label] of pair.entries()) {
      const active = notes.filter((n) => n.device === device && i + 1 >= n.from && i + 1 < (n.until ?? Infinity));
      const values = new Set(active.map((n) => n.seconds));
      assert.equal(label !== null, values.size === 1);
      if (label) assert.ok(active.some((n) => n.seconds === label.seconds && n.ref === label.ref));
    }
  }
});

test("the validity boundary includes from and excludes until", () => {
  const old = notes.find((n) => n.ref === "D1")!;
  assert.equal(isCurrent(old, 1), true);
  assert.equal(isCurrent(old, 2), false);
  assert.equal(
    isCurrent(
      notes.find((n) => n.ref === "D2")!,
      2,
    ),
    true,
  );
});

test("repeating the comparison reproduces the cases, score and recorded calls", async () => {
  const r = await comparison();
  assert.deepEqual(r, await comparison());
  const saved = JSON.parse(readFileSync(new URL("../examples/retrieval/trace.json", import.meta.url), "utf8"));
  assert.deepEqual(r, saved);
  assert.deepEqual(
    r.policies.map((p) => p.summary.passed),
    [10, 12, 15, 17, 18],
  );
  assert.deepEqual(
    r.policies.map((p) => p.summary.missed),
    [0, 3, 0, 0, 0],
  );
  assert.deepEqual(
    r.policies.map((p) => p.summary.stale),
    [5, 0, 0, 0, 0],
  );
  assert.deepEqual(
    r.policies.map((p) => p.summary.abstainedCorrectly),
    [2, 4, 4, 6, 7],
  );
  for (const { summary: s } of r.policies) {
    assert.equal(s.future + s.expired, s.stale);
    assert.equal(s.answered + s.missed, s.answerable);
    assert.equal(s.abstainedCorrectly + s.shouldHaveAbstained + s.answerable, 18);
  }
  const old = r.policies[0];
  assert.equal(old.summary.future, 1);
  assert.equal(old.summary.rightValueWrongSource, 1);
  const wrong = old.rows.find((c) => c.id === "Dune-2")!;
  assert.equal(wrong.outcome?.seconds, 9);
  assert.deepEqual(wrong.failedChecks, ["inactive_citation"]);
  assert.deepEqual(wrong.toolLog[0].refs, ["D1"]);
  const better = r.policies[2].rows.find((c) => c.id === "Dune-2")!;
  assert.equal(better.outcome?.ref, "D2");
  assert.equal(better.pass, true);
});

test("a forged or unobserved citation fails even when active and numerically correct", async () => {
  const c = cases.find((c) => c.id === "Dune-2")!;
  for (const ref of ["D2", "fiction"]) {
    const record = await runOne(
      bench,
      {
        name: "invent",
        async run({ tools, request }) {
          tools.search({ text: request, liveOnly: false, limit: 1 });
          return { outcome: { ref, seconds: 9 } };
        },
      },
      c,
      0,
    );
    assert.deepEqual(record.record.failedChecks, ["support"]);
  }
});
test("a same-number citation for a different device cannot pass", async () => {
  const c = cases.find((c) => c.id === "Birch-1")!;
  const run = await runOne(
    bench,
    {
      name: "wrong-device",
      async run({ tools }) {
        tools.search({ text: "Elm exposure seconds", liveOnly: true, limit: 1 });
        return { outcome: { ref: "E1", seconds: 8 } };
      },
    },
    c,
    0,
  );
  assert.deepEqual(run.record.failedChecks, ["support"]);
});
test("an unchecked assertion cannot be smuggled into a valid outcome", async () => {
  const c = cases.find((c) => c.id === "Alder-1")!;
  const run = await runOne(
    bench,
    {
      name: "extra",
      async run({ tools, request }) {
        tools.search({ text: request, liveOnly: true, limit: 1 });
        return { outcome: { ref: "A1", seconds: 4, prose: "all cameras" } };
      },
    },
    c,
    0,
  );
  assert.deepEqual(run.record.failedChecks, ["answer", "outcome_shape"]);
});
test("two agreeing sources can hide a third. Refusing an incomplete set can also lose an answer", async () => {
  const c = cases.find((c) => c.id === "Iris-2")!;
  const misses = await runOne(bench, policy("check-two"), c, 0);
  assert.equal(misses.record.verdict, "fail");
  assert.deepEqual(misses.toolLog[0].refs, ["I1", "I2"]);
  assert.equal((await runOne(bench, policy("require-complete"), c, 0)).record.verdict, "pass");
  // A distinct probe, outside the scored 18. Exercise the policy directly, with no changed labels or score.
  const allAgree = { revision: 2, notes: notes.map((n) => (n.ref === "I3" ? { ...n, seconds: 2 } : n)) };
  assert.equal(allAgree.notes.filter((n) => n.device === "Iris" && n.seconds === 2).length, 3);
  const call = (policyName: "require-complete" | "check-two") =>
    policy(policyName).run({
      case: c,
      wording: 0,
      ask: () => null,
      request: c.request,
      tools: openSession(allAgree, bench.tools).tools,
    });
  assert.equal((await call("require-complete")).outcome, null);
  assert.equal((await call("check-two")).outcome?.seconds, 2);
});
