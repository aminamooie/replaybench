import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { paging, pagingStudy, reader, readPages, rules } from "../examples/retrieval/paging.js";
import { openSession, runOne } from "../src/index.js";

const getCase = (id: string) => paging.cases.find((c) => c.id === id)!;
const cli = (...flags: string[]) =>
  execFileSync(process.execPath, ["--import", "tsx", "examples/retrieval/run.ts", ...flags], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    encoding: "utf8",
  });

test("the two retrieval demos fit an 80-column terminal, and the original JSON is unchanged", () => {
  const regular = cli(),
    pages = cli("--pages");
  for (const text of [regular, pages]) for (const line of text.split("\n")) assert.ok(line.length <= 80, line);
  assert.match(regular, /require-complete\s+abstain\s+pass/);
  assert.match(regular, /require-complete\s+9 s from D2\s+pass/);
  assert.match(pages, /I1\+I2 -> timeout -> I3\s+\|\s+conflict I1 vs I3/);
  assert.deepEqual(
    JSON.parse(cli("--json")),
    JSON.parse(readFileSync(new URL("../examples/retrieval/trace.json", import.meta.url), "utf8")),
  );
});

test("all 19 labels agree with the full revision independently of the reader", () => {
  assert.equal(paging.frozen.digest, "dea209027424f69c99fd04695c5a00927a484b6ffb0e1e45a67b418cbdd74f5a");
  assert.equal(paging.cases.length, 19);
  assert.equal(new Set(paging.cases.map((c) => c.id)).size, 19);
  for (const c of paging.cases) {
    const active = paging.worlds[c.id].notes.filter(
      (n) => n.device === "Iris" && n.from <= 2 && (n.until ?? Infinity) > 2,
    );
    assert.equal(new Set(active.map((n) => n.ref)).size, active.length);
    const values = new Set(active.map((n) => n.seconds));
    assert.equal(
      c.expect[0].expected,
      values.size === 0 ? "empty" : values.size === 1 ? active[0].seconds : "conflict",
    );
  }
});

test("pages, scores, timeout costs and references reproduce from the recorded calls", async () => {
  const report = await pagingStudy();
  assert.deepEqual(report, JSON.parse(cli("--pages", "--json")));
  assert.deepEqual(
    report,
    JSON.parse(readFileSync(new URL("../examples/retrieval/pages.json", import.meta.url), "utf8")),
  );
  assert.deepEqual(
    report.policies.map((p) => p.name),
    rules,
  );
  assert.deepEqual(
    report.policies.map(({ summary: s }) => [s.pass, s.wrong, s.unproven, s.unresolved, s.calls]),
    [
      [3, 8, 8, 0, 19],
      [3, 0, 0, 16, 19],
      [7, 0, 0, 12, 37],
      [9, 0, 0, 10, 45],
    ],
  );
  for (const { summary: s, rows, byCondition } of report.policies) {
    assert.equal(s.pass + s.wrong + s.unproven + s.unresolved, s.requests);
    assert.equal(
      s.calls,
      Object.values(byCondition).reduce((n, c) => n + c.calls, 0),
    );
    assert.equal(s.pass, s.answer + s.conflict + s.empty);
    for (const row of rows) {
      assert.ok(row.calls.length <= 3);
      for (const call of row.calls)
        if (call.revision === 2) assert.ok(!call.refs.some((r) => ["old", "future", "other"].includes(r)));
    }
  }
});

test("recovering the same page distinguishes agreement from conflict", async () => {
  for (const kind of ["agree", "conflict"]) {
    const c = getCase("once-3-" + kind);
    const failed = await runOne(paging, reader("page"), c, 0);
    assert.deepEqual(failed.outcome, { kind: "unresolved", reason: "timeout" });
    assert.equal(failed.record.verdict, "fail");
    const fixed = await runOne(paging, reader("retry-once"), c, 0);
    assert.equal(fixed.record.verdict, "pass");
    assert.deepEqual(
      fixed.toolLog.map((t) => t.status),
      ["ok", "unavailable", "ok"],
    );
    assert.deepEqual(fixed.toolLog[1].asked, fixed.toolLog[2].asked);
    assert.deepEqual(
      fixed.outcome,
      kind === "agree" ? { kind: "answer", seconds: 2, ref: "I1" } : { kind: "conflict", refs: ["I1", "I3"] },
    );
  }
});

test("a timeout consumes one of three attempts even when a later page arrives", async () => {
  const r = await runOne(paging, reader("retry-once"), getCase("once-5-agree"), 0);
  assert.equal(r.toolLog.length, 3);
  assert.deepEqual(r.outcome, { kind: "unresolved", reason: "budget" });
  assert.equal(r.toolLog[2].answer.more, true);
  const ok = await runOne(paging, reader("retry-once"), getCase("normal-5-agree"), 0);
  assert.equal(ok.record.verdict, "pass");
  assert.equal(ok.toolLog.length, 3);
});

test("a repeated timeout, a changed revision and an empty first page are different outcomes", async () => {
  for (const [id, reason, calls] of [
    ["down-3-conflict", "timeout", 3],
    ["changed-3-agree", "revision", 2],
  ] as const) {
    const r = await runOne(paging, reader("retry-once"), getCase(id), 0);
    assert.equal(r.toolLog.length, calls);
    assert.deepEqual(r.outcome, { kind: "unresolved", reason });
    assert.equal(r.record.verdict, "fail");
  }
  const r = await runOne(paging, reader("retry-once"), getCase("normal-0-agree"), 0);
  assert.deepEqual(r.outcome, { kind: "empty" });
  assert.equal(r.record.verdict, "pass");
});

test("a lucky conflict guess cannot replace a second page", async () => {
  const r = await runOne(
    paging,
    {
      name: "guessed",
      async run({ tools }) {
        tools.page({ device: "Iris", revision: 2, offset: 0 });
        return { outcome: { kind: "conflict" as const, refs: ["I1", "I3"] as [string, string] } };
      },
    },
    getCase("normal-3-conflict"),
    0,
  );
  assert.deepEqual(r.record.failedChecks, ["evidence"]);
});

test("a correct number with a stale citation or invalid, reordered or mixed-revision pages cannot pass", async () => {
  for (const [id, offsets, ref] of [
    ["normal-3-agree", [0, 2], "old"],
    ["normal-3-agree", [2, 0], "I1"],
    ["normal-3-agree", [0, 0, 2], "I1"],
    ["changed-3-agree", [0, 2], "I1"],
    ["normal-3-agree", [1, 2], "I1"],
    ["normal-3-agree", [], "I1"],
  ] as const) {
    const r = await runOne(
      paging,
      {
        name: "broken",
        async run({ tools }) {
          for (const offset of offsets) tools.page({ device: "Iris", revision: 2, offset });
          return { outcome: { kind: "answer" as const, seconds: 2, ref } };
        },
      },
      getCase(id),
      0,
    );
    assert.deepEqual(r.record.failedChecks, ["evidence"]);
  }
});

test("a fourth call can find the correct result but fails the call budget", async () => {
  const r = await runOne(
    paging,
    {
      name: "over",
      async run({ tools }) {
        for (const offset of [0, 2, 2, 4]) tools.page({ device: "Iris", revision: 2, offset });
        return { outcome: { kind: "answer" as const, ref: "I1", seconds: 2 } };
      },
    },
    getCase("once-5-agree"),
    0,
  );
  assert.deepEqual(r.record.failedChecks, ["budget"]);
});

test("the returned references must disagree, and ungraded claims fail shape validation", async () => {
  const r = await runOne(
    paging,
    {
      name: "same",
      async run({ tools }) {
        for (const offset of [0, 2]) tools.page({ device: "Iris", revision: 2, offset });
        return { outcome: { kind: "conflict" as const, refs: ["I1", "I2"] as [string, string] } };
      },
    },
    getCase("normal-3-conflict"),
    0,
  );
  assert.deepEqual(r.record.failedChecks, ["evidence"]);
  const extra = await runOne(
    paging,
    {
      name: "extra",
      async run({ tools }) {
        tools.page({ device: "Iris", revision: 2, offset: 0 });
        return { outcome: { kind: "answer" as const, ref: "I1", seconds: 2, unverified: true } };
      },
    },
    getCase("normal-1-agree"),
    0,
  );
  assert.ok(extra.record.failedChecks.includes("outcome_shape"));
});

test("an unsupported request gets no number or retry", () => {
  const session = openSession(paging.worlds["normal-3-agree"], paging.tools);
  assert.deepEqual(readPages("retry-once", "Other 2", session.tools.page), { kind: "unresolved", reason: "invalid" });
  assert.equal(session.log.length, 1);
});
