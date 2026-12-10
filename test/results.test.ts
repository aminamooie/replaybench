// The committed run (results/).
//
// - Its journal holds every run of the frozen set, once, each finished, and every call settled at what
//   its tokens cost at the prices on record.
// - Today's checks grade it the same, once every recorded tool call is made again.
// - The READMEs' table, spend, prices, cap, time and commit are the journal's own and its console
//   log's, and the console log agrees with the journal.
//
// So a change to the checks, the town or a README that no longer matches the run fails here. So does
// evidence edited to say something else. Each check is a function, and a test feeds it each
// counterexample the reviews found, to show it is caught.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  costNanoUsd,
  frozenRunList,
  readJournal,
  regionFactor,
  regrade,
  renderArmTable,
  runArm,
  runKey,
  sameData,
  setName,
  SpendGuard,
  summarizeArm,
  finishedRecords,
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
/** The lines of a page a reader sees: HTML comments taken out. */
const shownLines = (page: string) => page.replace(/<!--[\s\S]*?-->/g, "").split("\n");
/** A page as a reader sees it, with every run of white space one space. */
const shown = (page: string) => shownLines(page).join("\n").replace(/\s+/g, " ");
/** How many times `part` appears in what a reader sees of `page`. */
const seen = (page: string, part: string) => shown(page).split(shown(part)).length - 1;
/** How many table rows a reader sees that name `name`, however it is set. */
const rowsNaming = (page: string, name: string) =>
  shownLines(page).filter((line) => line.trimStart().startsWith("|") && line.includes(name)).length;
const dollars = (nano: number, places: number) => `$${(nano / 1e9).toFixed(places)}`;
const tokens = (count: number) => count.toLocaleString("en-US");
const isCount = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0;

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
    const id = String(line.id);
    if (line.status !== 200 || line.reportedModel !== MODEL) problems.push(`call ${id} is not ${MODEL}'s`);
    const counts = [line.inputTokens, line.outputTokens, line.cachedInputTokens ?? 0, line.cacheWriteTokens ?? 0];
    if (
      !counts.every(isCount) ||
      Number(line.inputTokens) < Number(line.cachedInputTokens ?? 0) + Number(line.cacheWriteTokens ?? 0)
    )
      problems.push(`call ${id} reports token counts that cannot be`);
    if (Number(line.costNano) !== costs.get(id)) problems.push(`call ${id} is charged other than its tokens cost`);
  }
  // Each run's own record, as written, carries what its calls cost and how many there were; the
  // journal's total is their sum.
  const runOf = new Map(sent.map((line) => [String(line.id), String(line.key)]));
  const byRun = new Map<string, { cost: number; calls: number }>();
  for (const [id, cost] of costs) {
    const run = byRun.get(runOf.get(id)!) ?? { cost: 0, calls: 0 };
    byRun.set(runOf.get(id)!, { cost: run.cost + cost, calls: run.calls + 1 });
  }
  for (const entry of journal.results) {
    const run = byRun.get(entry.key) ?? { cost: 0, calls: 0 };
    if (
      entry.record.costMicrousd !== Math.ceil(run.cost / 1_000) ||
      entry.record.modelCalls !== run.calls ||
      entry.record.unpricedCalls !== 0
    )
      problems.push(`the run ${entry.key} is recorded at other than what its calls cost`);
  }
  const total = [...costs.values()].reduce((sum, cost) => sum + cost, 0);
  if (journal.spentNano !== total) problems.push("the journal's total is not the sum of its calls");
  return problems;
}

/** The table the journal gives, as the example prints it. The scripted reference arm takes no time. */
async function tableOf(journal: JournalState): Promise<string> {
  const reference = await runArm(BENCH, referenceArm, { clock: () => 0 });
  return renderArmTable([reference.summary, summarizeArm(ARM, finishedRecords(journal, ARM))], FROZEN);
}

/** The run's start, end, commit and cap, from its console log; and what is wrong with the log. */
async function consoleOf(log: string) {
  const start = /^start (\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})Z at ([0-9a-f]{40})$/m.exec(log);
  const end = /^end (\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})Z$/m.exec(log);
  const cap = new RegExp(
    `^Set ${setName(FROZEN)}; cap USD (\\d+)\\.(\\d{2}), USD 0\\.0000 spent before this session\\.$`,
    "m",
  ).exec(log);
  const problems: string[] = [];
  if (!start || !end || !cap) return { problems: ["the log does not name the run's start, end and cap"] };
  if (end[1] !== start[1] || end[2] < start[2]) problems.push("the run does not end on its day, after it starts");
  const journal = readOk(JOURNAL);
  for (const said of [
    "Ran 12, 0 already done, 0 left.",
    `Spent USD ${(journal.spentNano / 1e9).toFixed(4)} in all, of which USD 0.0000 is held at a call's worst case`,
    "exit 0",
    await tableOf(journal),
  ])
    if (log.split(said).length - 1 !== 1) problems.push(`the log does not say, once: ${said.split("\n")[0]}`);
  return {
    problems,
    day: new Date(`${start[1]}T00:00:00Z`).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }),
    from: start[2].slice(0, 5),
    to: end[2].slice(0, 5),
    commit: start[3].slice(0, 7),
    capUsd: cap[2] === "00" ? cap[1] : `${cap[1]}.${cap[2]}`,
  };
}

/** What is wrong with what the READMEs say of the run: nothing, when they say what its records hold. */
async function readmeProblems(readme: string, resultsReadme: string, log = CONSOLE): Promise<string[]> {
  const journal = readOk(JOURNAL);
  const lines = linesOf(JOURNAL);
  const problems: string[] = [];
  if (seen(readme, await tableOf(journal)) !== 1 || rowsNaming(readme, MODEL) !== 1)
    problems.push("the README does not show the journal's table, once, where a reader sees it");
  const calls = lines.filter((line) => line.t === "dispatch").length;
  const spent = `It spent **${dollars(journal.spentNano, 4)}**, over ${calls} model calls.`;
  if (seen(readme, spent) !== 1) problems.push(`the README does not say, once: ${spent}`);
  const settled = lines.filter((line) => line.t === "settled");
  const sum = (field: string) => settled.reduce((total, line) => total + Number(line[field] ?? 0), 0);
  const price = priceOf(journal);
  const cached = sum("cachedInputTokens") === 0 ? "none" : tokens(sum("cachedInputTokens"));
  for (const said of [
    `**Spent:** ${dollars(journal.spentNano, 4)}, over ${calls} model calls.`,
    `${tokens(sum("inputTokens"))} input tokens, ${cached} read from a cache, and ${tokens(sum("outputTokens"))} output ` +
      `tokens, at $${price.input / 1_000} and $${price.output / 1_000} per million.`,
  ])
    if (seen(resultsReadme, said) !== 1) problems.push(`results/README.md does not say, once: ${said}`);

  // The time, cap and commit are not in the journal: they come from the run's console log.
  const run = await consoleOf(log);
  problems.push(...run.problems);
  if (!("day" in run)) return problems;
  const said = `on ${run.day}, with commit \`${run.commit}\` and a $${run.capUsd} cap.`;
  if (seen(readme, said) !== 1) problems.push(`the README does not say, once: ${said}`);
  for (const line of [
    `${run.day}, ${run.from}–${run.to} UTC, with commit \`${run.commit}\`.`,
    `**Cap:** $${run.capUsd}.`,
  ])
    if (seen(resultsReadme, line) !== 1) problems.push(`results/README.md does not say, once: ${line}`);
  return problems;
}

/** What is wrong with the README's cap for a run like the committed one: nothing, when it fits. */
async function capProblems(readme: string): Promise<string[]> {
  const commands = shownLines(readme)
    .filter((line) => /^\s*REPLAYBENCH_CAP_USD=/.test(line))
    .map((line) => line.trim());
  if (commands.length !== 1) return [`the README gives ${commands.length} paid commands, not one`];
  const command = commands[0];
  const problems: string[] = [];
  const elsewhere = shownLines(EXAMPLE_README).filter((line) => /^\s*REPLAYBENCH_CAP_USD=/.test(line));
  if (elsewhere.length !== 1 || elsewhere[0].trim() !== command)
    problems.push("the example's README gives another paid command");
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

  test("is what its console log printed, and the table, spend, prices, time and commit the READMEs show", async () => {
    assert.deepEqual((await consoleOf(CONSOLE)).problems, []);
    assert.deepEqual(await readmeProblems(README, RESULTS_README), []);
  });

  test("fits under the README's cap, which leaves room for twelve runs as dear as its dearest", async () => {
    assert.deepEqual(await capProblems(README), []);
  });
});

describe("the checks on the committed run catch", () => {
  /** The journal with its `nth` line of a kind changed. */
  const changed = (kind: string, nth: number, change: (line: Line) => Line) => {
    let at = -1;
    return linesOf(JOURNAL)
      .map((line) => (line.t === kind && ++at === nth ? change(line) : line))
      .map((line) => JSON.stringify(line))
      .join("\n");
  };
  const caught = (problems: string[], pattern: RegExp) =>
    assert.ok(
      problems.some((problem) => pattern.test(problem)),
      `not caught: ${pattern} in ${JSON.stringify(problems)}`,
    );

  test("a call charged other than its tokens cost", () => {
    caught(
      journalProblems(changed("settled", 0, (line) => ({ ...line, inputTokens: Number(line.inputTokens) + 1e6 }))),
      /charged other than its tokens cost/,
    );
  });

  test("token counts that cannot be, even when their costs and sums still agree", () => {
    // A review's counterexample: 1,000 input tokens moved onto a call and 200 output tokens off it,
    // and the reverse on the next, so each charge and every total still matched.
    const moved = linesOf(
      changed("settled", 0, (line) => ({
        ...line,
        inputTokens: Number(line.inputTokens) + 1_000,
        outputTokens: Number(line.outputTokens) - 200,
      })),
    )
      .map((line, index, all) =>
        line.t === "settled" && all.slice(0, index).filter((each) => each.t === "settled").length === 1
          ? { ...line, inputTokens: Number(line.inputTokens) - 1_000, outputTokens: Number(line.outputTokens) + 200 }
          : line,
      )
      .map((line) => JSON.stringify(line))
      .join("\n");
    caught(journalProblems(moved), /token counts that cannot be/);
  });

  test("a run's own record changed, which the journal's reading would make up for", () => {
    const zeroed = linesOf(JOURNAL)
      .map((line) =>
        line.t === "result" ? { ...line, record: { ...(line.record as Line), costMicrousd: 0, modelCalls: 0 } } : line,
      )
      .map((line) => JSON.stringify(line))
      .join("\n");
    caught(journalProblems(zeroed), /recorded at other than what its calls cost/);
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
    caught(journalProblems(swapped), /not every run of the set/);
  });

  test("a correct table hidden in a comment beside a wrong one a reader sees", async () => {
    const table = await tableOf(readOk(JOURNAL));
    const wrong = table.replace(`| ${ARM} | 12 / 12 |`, `| ${ARM} | 0 / 12 |`);
    assert.notEqual(wrong, table);
    caught(await readmeProblems(README.replace(table, `<!--\n${table}\n-->\n${wrong}`), RESULTS_README), /table/);
  });

  test("a second table, with the arm's name set another way", async () => {
    const extra = `\n| Arm | Delivered |\n|---|---|\n| **${ARM}** | 0 / 12 |\n`;
    caught(await readmeProblems(`${README}${extra}`, RESULTS_README), /table/);
  });

  test("a second paid command, indented or not", async () => {
    for (const extra of ["REPLAYBENCH_CAP_USD=99 REPLAYBENCH_SET=x npm run example", "  REPLAYBENCH_CAP_USD=99 x"])
      caught(await capProblems(`${README}\n${extra}\n`), /paid commands, not one/);
  });

  test("a spend, prices, a cap or a commit the run did not have", async () => {
    caught(await readmeProblems(README.replace("**$0.7732**", "**$0.7731**"), RESULTS_README), /It spent/);
    caught(await readmeProblems(README, RESULTS_README.replace("**Cap:** $5.", "**Cap:** $4.")), /Cap/);
    caught(
      await readmeProblems(
        README,
        RESULTS_README.replace("at $4 and $20 per million", "at $400 and $2,000 per million"),
      ),
      /per million/,
    );
    caught(
      await readmeProblems(README.replace("commit `6dcc5d1` and", "commit `8294cd2` and"), RESULTS_README),
      /commit/,
    );
    caught(
      await capProblems(README.replaceAll("REPLAYBENCH_CAP_USD=2 ", "REPLAYBENCH_CAP_USD=1 ")),
      /do not fit|another paid command|basis/,
    );
  });

  test("a console log that ends before it starts, exits with an error, or gives another total", async () => {
    caught(
      (await consoleOf(CONSOLE.replace("end 2026-12-10T", "end 2026-12-09T"))).problems,
      /end on its day, after it starts/,
    );
    caught((await consoleOf(CONSOLE.replace("exit 0", "exit 1"))).problems, /exit 0/);
    caught((await consoleOf(CONSOLE.replace("Spent USD 0.7732", "Spent USD 99.0000"))).problems, /Spent USD/);
  });
});
