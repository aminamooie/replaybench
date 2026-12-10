// The committed run (results/).
//
// - Its journal holds every run of the frozen set, once, each finished, and every call settled at what
//   its tokens cost at the prices on record.
// - Today's checks grade it the same, once every recorded tool call is made again.
// - The READMEs' table, spend, cap, time and commit are the journal's own and its console log's.
//
// So a change to the checks, the town or a README that no longer matches the run fails here. So does a
// correct table kept where a reader can't see it, beside a wrong one they can. Each check is a function,
// and a test feeds it a counterexample a review found, to show it is caught.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  costNanoUsd,
  finishedRecords,
  frozenRunList,
  readJournal,
  regionFactor,
  regrade,
  renderArmTable,
  runArm,
  runKey,
  sameData,
  SpendGuard,
  summarizeArm,
  type JournalState,
  type ModelPrice,
} from "../src/index.js";
import { referenceArm } from "../examples/city-outings/arms/scripted.js";
import { BENCH } from "../examples/city-outings/bench.js";
import { CASES, FROZEN } from "../examples/city-outings/cases.js";
import { PRICES } from "../examples/city-outings/prices.js";

const NAME = "smoke-claude-opus-5-5-medium-2026-12-10";
const MODEL = "claude-opus-5-5";
const ARM = `claude:${MODEL}`;
const file = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const JOURNAL = file(`results/${NAME}.jsonl`);
const CONSOLE = file(`results/${NAME}.console.txt`);
const README = file("README.md");
const EXAMPLE_README = file("examples/city-outings/README.md");
const RESULTS_README = file("results/README.md");

type Line = Record<string, unknown>;
const linesOf = (text: string): Line[] =>
  text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Line);
/** A page as a reader sees it: no HTML comments, and every run of white space one space. */
const shown = (text: string) => text.replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, " ");
/** How many times `part` appears in what a reader sees of `page`. */
const seen = (page: string, part: string) => shown(page).split(shown(part)).length - 1;
const dollars = (nano: number, places: number) => `$${(nano / 1e9).toFixed(places)}`;
const tokens = (count: number) => count.toLocaleString("en-US");

const readOk = (text: string): JournalState => {
  const journal = readJournal(text);
  assert.ok(journal.ok, journal.ok ? "" : journal.reason);
  return journal;
};
/** The prices a journal's header says its calls were held and charged at. */
const priceOf = (journal: JournalState): ModelPrice =>
  (journal.header?.config as { price?: ModelPrice } | undefined)?.price as ModelPrice;

/** What each settled call cost at the journal's prices, worked out again from the tokens it reported. */
function costsOf(lines: Line[], price: ModelPrice): Map<string, number> {
  const costs = new Map<string, number>();
  for (const line of lines.filter((each) => each.t === "settled")) {
    const factor = regionFactor(price, line.region === undefined ? undefined : String(line.region));
    const usage = {
      inputTotal: Number(line.inputTokens),
      inputCacheRead: Number(line.cachedInputTokens ?? 0),
      inputCacheWrite: Number(line.cacheWriteTokens ?? 0),
      outputTotal: Number(line.outputTokens),
    };
    costs.set(String(line.id), factor === undefined ? Number.NaN : Math.ceil(costNanoUsd(price, usage) * factor));
  }
  return costs;
}

/** What is wrong with a journal as the record of the committed run: nothing, when it is that record. */
function journalProblems(text: string): string[] {
  const journal = readJournal(text);
  if (!journal.ok) return [journal.reason];
  const lines = linesOf(text);
  const problems: string[] = [];
  if (!sameData(journal.header?.set, FROZEN)) problems.push("it was made on another set");
  const price = priceOf(journal);
  if (!sameData(price, PRICES[MODEL])) problems.push("it was priced at other prices than the ones on record");
  const wanted = frozenRunList(CASES)
    .map((row) => runKey({ arm: ARM, ...row, repeat: 0 }))
    .sort();
  const made = journal.results.map((entry) => entry.key).sort();
  if (!sameData(made, wanted)) problems.push(`it is not every run of the set, once each: ${made.join(", ")}`);
  if (journal.incomplete.length || journal.interrupted.length) problems.push("a run did not finish");
  if (journal.uncertainNano !== 0) problems.push("a call is counted at its worst case");
  const sent = lines.filter((line) => line.t === "dispatch");
  const settled = lines.filter((line) => line.t === "settled");
  if (!sameData(sent.map((line) => line.id).sort(), settled.map((line) => line.id).sort()))
    problems.push("a call was not settled exactly once");
  const costs = costsOf(lines, price);
  for (const line of settled) {
    if (line.status !== 200 || line.reportedModel !== MODEL) problems.push(`call ${String(line.id)} is not ${MODEL}'s`);
    if (Number(line.costNano) !== costs.get(String(line.id)))
      problems.push(`call ${String(line.id)} is charged other than its tokens cost`);
  }
  // Each run's record carries what its calls cost, and the journal's total is their sum.
  const runOf = new Map(sent.map((line) => [String(line.id), String(line.key)]));
  const byRun = new Map<string, number>();
  for (const [id, cost] of costs) byRun.set(runOf.get(id)!, (byRun.get(runOf.get(id)!) ?? 0) + cost);
  for (const record of finishedRecords(journal, ARM)) {
    const key = runKey({ arm: ARM, caseId: record.caseId, wording: record.wording, repeat: 0 });
    if (record.costMicrousd !== Math.ceil((byRun.get(key) ?? 0) / 1_000))
      problems.push(`the run ${key} is recorded at other than what its calls cost`);
  }
  const total = [...costs.values()].reduce((sum, cost) => sum + cost, 0);
  if (journal.spentNano !== total) problems.push("the journal's total is not the sum of its calls");
  return problems;
}

/** The table the journal gives, as the example prints it. */
async function tableOf(journal: JournalState): Promise<string> {
  const reference = await runArm(BENCH, referenceArm);
  return renderArmTable([reference.summary, summarizeArm(ARM, finishedRecords(journal, ARM))], FROZEN);
}

/** What is wrong with what the READMEs say of the run: nothing, when they say what its records hold. */
async function readmeProblems(readme: string, resultsReadme: string): Promise<string[]> {
  const journal = readOk(JOURNAL);
  const lines = linesOf(JOURNAL);
  const problems: string[] = [];
  const table = await tableOf(journal);
  if (seen(readme, table) !== 1 || seen(readme, `| ${ARM} |`) !== 1)
    problems.push("the README does not show the journal's table, once, where a reader sees it");
  const calls = lines.filter((line) => line.t === "dispatch").length;
  const spent = `It spent **${dollars(journal.spentNano, 4)}**, over ${calls} model calls.`;
  if (seen(readme, spent) !== 1) problems.push(`the README does not say, once: ${spent}`);
  const settled = lines.filter((line) => line.t === "settled");
  const sum = (field: string) => settled.reduce((total, line) => total + Number(line[field] ?? 0), 0);
  for (const said of [
    `**Spent:** ${dollars(journal.spentNano, 4)}, over ${calls} model calls.`,
    `${tokens(sum("inputTokens"))} input tokens, ${sum("cachedInputTokens") === 0 ? "none" : tokens(sum("cachedInputTokens"))} read from a cache, and ${tokens(sum("outputTokens"))} output tokens`,
  ])
    if (seen(resultsReadme, said) !== 1) problems.push(`results/README.md does not say, once: ${said}`);

  // The time, cap and commit are not in the journal: they come from the run's console log.
  const start = /^start (\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}Z at ([0-9a-f]{40})$/m.exec(CONSOLE);
  const end = /^end \d{4}-\d{2}-\d{2}T(\d{2}:\d{2}):\d{2}Z$/m.exec(CONSOLE);
  const cap = /cap USD (\d+)\.00, USD 0\.0000 spent before this session\./.exec(CONSOLE);
  assert.ok(start && end && cap, "the console log names the run's start, end and cap");
  const commit = start[3].slice(0, 7);
  const day = new Date(`${start[1]}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  for (const said of [`on ${day}, with commit \`${commit}\` and a $${cap[1]} cap.`])
    if (seen(readme, said) !== 1) problems.push(`the README does not say, once: ${said}`);
  for (const said of [`${day}, ${start[2]}–${end[1]} UTC, with commit \`${commit}\`.`, `**Cap:** $${cap[1]}.`])
    if (seen(resultsReadme, said) !== 1) problems.push(`results/README.md does not say, once: ${said}`);
  return problems;
}

/** What is wrong with the README's cap for a run like the committed one: nothing, when it fits. */
async function capProblems(readme: string): Promise<string[]> {
  const shownLines = readme.replace(/<!--[\s\S]*?-->/g, "").split("\n");
  const commands = shownLines.filter((line) => /^REPLAYBENCH_CAP_USD=\S+ /.test(line));
  if (commands.length !== 1) return [`the README gives ${commands.length} paid commands, not one`];
  const command = commands[0];
  const problems: string[] = [];
  if (seen(EXAMPLE_README, command) !== 1) problems.push("the example's README gives another paid command");
  const capUsd = Number(/^REPLAYBENCH_CAP_USD=(\d+(?:\.\d{1,2})?) /.exec(command)?.[1]);
  if (!(capUsd > 0)) return [...problems, "the paid command names no cap"];

  // The run's own admissions, holds and charges, replayed in order through a guard at that cap.
  const lines = linesOf(JOURNAL);
  const costs = costsOf(lines, priceOf(readOk(JOURNAL)));
  const guard = new SpendGuard(capUsd * 1e6);
  const held = new Map<string, number>();
  for (const line of lines) {
    if (line.t === "run" && !guard.admit(Number(line.admittedNano) / 1e3, "estimate").admitted)
      problems.push(`the run ${String(line.key)} would not have started`);
    if (line.t === "dispatch") {
      const answer = await Promise.race([guard.reserve(Number(line.reservedNano)), Promise.resolve("waits")]);
      if (!sameData(answer, { ok: true })) problems.push(`call ${String(line.id)} would not have been sent`);
      else held.set(String(line.id), Number(line.reservedNano));
    }
    if (line.t === "settled" && held.has(String(line.id)))
      guard.settleCall(held.get(String(line.id))!, costs.get(String(line.id))!);
  }

  // The basis the README gives for its cap: twelve runs as dear as the dearest, and the dearest hold.
  const runOf = new Map<string, string>();
  const byRun = new Map<string, number>();
  let dearestHold = 0;
  for (const line of lines) {
    if (line.t === "dispatch") {
      runOf.set(String(line.id), String(line.key));
      dearestHold = Math.max(dearestHold, Number(line.reservedNano));
    }
    if (line.t === "settled") {
      const key = runOf.get(String(line.id))!;
      byRun.set(key, (byRun.get(key) ?? 0) + costs.get(String(line.id))!);
    }
  }
  const dearestRun = Math.max(...byRun.values());
  if (12 * dearestRun + dearestHold > capUsd * 1e9) problems.push("twelve runs as dear as the dearest do not fit");
  const spent = [...costs.values()].reduce((sum, cost) => sum + cost, 0);
  const basis =
    `**The $${capUsd} here comes from the run below**, which spent ${dollars(spent, 2)}. It covers twelve runs as ` +
    `dear as that run's dearest (${dollars(dearestRun, 2)}), plus the most one call was held at (${dollars(dearestHold, 2)}).`;
  if (seen(readme, basis) !== 1) problems.push(`the README does not give, once, the basis for its cap: ${basis}`);
  return problems;
}

describe("the committed run", () => {
  test("is every run of the set, once, each finished, every call settled at what its tokens cost", () => {
    assert.deepEqual(journalProblems(JOURNAL), []);
  });

  test("is graded the same by today's checks, once every recorded tool call is made again", () => {
    const graded = regrade(BENCH, readOk(JOURNAL));
    assert.ok(graded.ok, graded.ok ? "" : graded.reason);
    assert.equal(graded.runs.length, 12);
    assert.equal(graded.changed, 0, "a check that grades the committed run differently needs a new results section");
  });

  test("is the table, the spend, the time and the commit the READMEs show", async () => {
    assert.deepEqual(await readmeProblems(README, RESULTS_README), []);
    assert.ok(
      CONSOLE.includes(await tableOf(readOk(JOURNAL))),
      "the table printed when the run was made is the journal's",
    );
  });

  test("fits under the README's cap, which leaves room for twelve runs as dear as its dearest", async () => {
    assert.deepEqual(await capProblems(README), []);
  });
});

describe("the checks on the committed run catch", () => {
  const first = (text: string, kind: string, change: (line: Line) => Line) => {
    let done = false;
    return text
      .trim()
      .split("\n")
      .map((raw) => {
        const line = JSON.parse(raw) as Line;
        if (done || line.t !== kind) return raw;
        done = true;
        return JSON.stringify(change(line));
      })
      .join("\n");
  };

  test("a call charged other than its tokens cost", () => {
    const inflated = first(JOURNAL, "settled", (line) => ({ ...line, inputTokens: Number(line.inputTokens) + 1e6 }));
    assert.ok(journalProblems(inflated).some((problem) => /charged other than its tokens cost/.test(problem)));
  });

  test("a run swapped for another repeat of a wording already made", () => {
    // A review's counterexample: the paraphrase's run renamed as a second repeat of wording 0, its
    // identities kept consistent, so the journal reads and regrades as twelve good runs.
    const renamed = `${ARM}|coffee-now|0|1`;
    const swapped = linesOf(JOURNAL.replaceAll(`${ARM}|coffee-now|1|0`, renamed))
      .map((line) =>
        line.t === "result" && line.key === renamed
          ? { ...line, wording: 0, repeat: 1, record: { ...(line.record as Line), wording: 0 } }
          : line,
      )
      .map((line) => JSON.stringify(line))
      .join("\n");
    assert.ok(readJournal(swapped).ok, "the swap is a journal that reads");
    assert.ok(journalProblems(swapped).some((problem) => /not every run of the set/.test(problem)));
  });

  test("a correct table hidden in a comment beside a wrong one a reader sees", async () => {
    const table = await tableOf(readOk(JOURNAL));
    const wrong = table.replace(`| ${ARM} | 12 / 12 |`, `| ${ARM} | 0 / 12 |`);
    assert.notEqual(wrong, table);
    const hidden = README.replace(table, `<!--\n${table}\n-->\n${wrong}`);
    assert.ok((await readmeProblems(hidden, RESULTS_README)).some((problem) => /journal's table/.test(problem)));
  });

  test("a second, visible table or a second paid command", async () => {
    const table = await tableOf(readOk(JOURNAL));
    assert.ok((await readmeProblems(`${README}\n${table}\n`, RESULTS_README)).length > 0);
    assert.ok((await capProblems(`${README}\nREPLAYBENCH_CAP_USD=99 REPLAYBENCH_SET=x npm run example\n`)).length > 0);
  });

  test("a spend, a cap or a commit the run did not have", async () => {
    assert.ok((await readmeProblems(README.replace("**$0.7732**", "**$0.7731**"), RESULTS_README)).length > 0);
    assert.ok((await readmeProblems(README, RESULTS_README.replace("**Cap:** $5.", "**Cap:** $4."))).length > 0);
    assert.ok(
      (await readmeProblems(README.replace("commit `6dcc5d1` and", "commit `8294cd2` and"), RESULTS_README)).length > 0,
    );
    assert.ok((await capProblems(README.replaceAll("REPLAYBENCH_CAP_USD=2 ", "REPLAYBENCH_CAP_USD=1 "))).length > 0);
  });
});
