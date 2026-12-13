import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readJournal } from "../src/index.js";
import {
  countQuestions,
  questionStudy,
  questionRow,
  questionPage,
  describeQuestions,
} from "../examples/city-outings/questions.js";

const saved = readFileSync(
  new URL("../results/smoke-claude-opus-5-5-medium-2026-12-10.jsonl", import.meta.url),
  "utf8",
);
const parsed = readJournal(saved);
if (!parsed.ok) throw new Error(parsed.reason);
const entries = parsed.results;
const all = entries.map(questionRow);
const ask = entries.find((r) => r.caseId === "hours-outage")!;
const disputed = all.filter((r) => r.excess);
const keys = disputed.map((r) => r.key);

test("count questions from the trace and reconstruct only replies supplied by the frozen example", () => {
  assert.equal(all.length, 12);
  assert.deepEqual(
    all.filter((r) => r.asks.length).map((r) => [r.caseId, r.wording, r.allowance, r.asks[0].reply]),
    [
      ["dinner-then-dessert", 1, 0, null],
      ["hours-outage", 0, 0, null],
      ["pharmacy-ask", 0, 1, "I'm at work."],
    ],
  );
  assert.match(disputed[0].request, /ending back at my place/);
  assert.match(disputed[1].request, /before it closes/);
  assert.equal(disputed[0].asks[0].question, disputed[1].asks[0].question);
});

test("the pinned metric and sensitivity cases stay separate from the overall result", async () => {
  const report = await questionStudy(saved);
  assert.deepEqual([report.delivered, report.modelCalls, report.limit, report.recordedGate], [12, 54, 0.05, "blocked"]);
  assert.deepEqual(
    report.scenarios.map((s) => [s.above, s.passesQuestionRule]),
    [
      [2, false],
      [1, false],
      [1, false],
      [0, true],
    ],
  );
  assert.deepEqual(entries.map(questionRow), all);
  assert.match(describeQuestions(report), /1\/12 \(8.3%\) fails/);
  assert.equal(
    report.scenarios.some((s) => "verdict" in s),
    false,
  );
  await assert.rejects(questionStudy(saved.replace("Where are you", "Why are you")), /unmodified/);
});

test("a two-question excess still counts when a single additional question is permitted", () => {
  const revised = { ...disputed[0], asks: [...disputed[0].asks, ...disputed[0].asks] };
  assert.equal(countQuestions([revised], [revised.key], 0.05).above, 1);
  assert.equal(countQuestions([revised], [], 1).passesQuestionRule, true);
  const twenty = Array.from({ length: 20 }, (_, i) => ({
    ...all[0],
    key: String(i),
    asks: i === 0 ? revised.asks : [],
  }));
  assert.deepEqual(countQuestions(twenty, [], 0.05), { above: 1, total: 20, share: 0.05, passesQuestionRule: true });
});

test("empty samples, duplicated keys, stale allowances and incomplete evidence are refused", () => {
  for (const limit of [-1, 1.01, NaN, Infinity]) assert.throws(() => countQuestions(all, [], limit));
  for (const keysToUse of [[keys[0], keys[0]], ["absent"]]) assert.throws(() => countQuestions(all, keysToUse, 0.05));
  assert.throws(() => countQuestions([], [], 0.05));
  assert.throws(() => countQuestions([all[0], all[0]], [], 0.05));
  assert.throws(() => countQuestions([{ ...all[0], allowance: 0.5 }], [], 0.05));
  assert.throws(() => questionRow({ ...ask, caseId: "absent" }));
  assert.throws(() => questionRow({ ...ask, wording: 100 }));
  assert.throws(() => questionRow({ ...ask, record: { ...ask.record, necessaryQuestions: 1 } }));
  assert.throws(() => questionRow({ ...ask, record: { ...ask.record, questionsAsked: 0 } }));
  for (const trace of [undefined, [], [null], [{ tool: "ask_person", input: {} }]])
    assert.throws(() => questionRow({ ...ask, trace }));
});

test("the offline viewer contains only the reproducible questions and scenario counts", async () => {
  const report = await questionStudy(saved);
  const template = readFileSync(new URL("../examples/city-outings/questions.template", import.meta.url), "utf8");
  const html = readFileSync(new URL("../results/questions.html", import.meta.url), "utf8");
  assert.equal(questionPage(report, template), html);
  assert.deepEqual(JSON.parse(html.split('id="study">')[1].split("</script>", 1)[0]), report);
  assert.throws(() => questionPage(report, "missing"));
  assert.throws(() => questionPage(report, "<!--STUDY--><!--STUDY-->"));
  const data = questionPage({ ...report, rows: [{ ...all[0], request: "</script>$&" }] }, "<!--STUDY-->");
  assert(!data.includes("</script>"));
  assert.equal(JSON.parse(data).rows[0].request, "</script>$&");
});
