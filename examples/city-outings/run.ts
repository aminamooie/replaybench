// The example, from the command line.
//
//   npm run example
//       The two scripted arms, free: the results table, what each hasty run fell into, and whether
//       the hasty arm could replace the reference one under the frozen criteria.
//
//   REPLAYBENCH_CAP_USD=2 REPLAYBENCH_SET=1.0.0:<digest> npm run example -- --arm claude [--model <id>] [--effort <level>]
//       A paid run of Claude over the whole set, held to the cap you give, with every call journaled in
//       .replaybench/. Stop it at any point and start it again: it resumes, never pays for a run twice,
//       and leaves interrupted runs for you to decide on. The Anthropic SDK finds your credentials the
//       usual way (ANTHROPIC_API_KEY, or a profile from `ant auth login`).

import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  anthropicMessages,
  checkPin,
  createBoundary,
  finishedRecords,
  freeze,
  freezeCriteria,
  frozenRunList,
  judgePromotion,
  openJournalFile,
  readAuthorization,
  readJournal,
  renderArmTable,
  runArm,
  runStage,
  setName,
  SpendGuard,
  summarizeArm,
  validateCases,
  type JournalHeader,
  type RunRecord,
} from "../../src/index.js";
import { claudeArm } from "./arms/claude.js";
import { hastyArm, referenceArm } from "./arms/scripted.js";
import { BENCH, CRITERIA, CRITERIA_PIN, FAMILIES, PRICES } from "./bench.js";
import { CASES, FROZEN, WORLDS } from "./cases.js";

const argument = (name: string): string | undefined => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
};

const failures = (runs: readonly RunRecord[]): string[] =>
  runs
    .filter((run) => run.verdict === "fail")
    .map(
      (run) =>
        `  ${run.caseId}#${run.wording}: ${[...run.failedChecks.filter((check) => !run.forbiddenHit.includes(check)), ...run.forbiddenHit.map((check) => `FORBIDDEN ${check}`)].join(", ")}${run.errorCode ? ` (${run.errorCode})` : ""}`,
    );

async function main(): Promise<number> {
  // The set and the criteria have to be the ones that were pinned, and the set well formed, before anything is run.
  const moved =
    checkPin(FROZEN, freeze({ version: FROZEN.version, cases: CASES, worlds: WORLDS })) ??
    checkPin(CRITERIA_PIN, freezeCriteria(CRITERIA));
  if (moved) {
    console.error(moved);
    return 1;
  }
  const problems = validateCases(CASES, WORLDS);
  if (problems.length) {
    console.error(problems.join("\n"));
    return 1;
  }
  console.log(`Criteria ${CRITERIA_PIN.version}, digest ${CRITERIA_PIN.digest}.`);

  const reference = await runArm(BENCH, referenceArm);
  if (argument("arm") !== "claude") {
    const hasty = await runArm(BENCH, hastyArm);
    console.log(renderArmTable([reference.summary, hasty.summary], FROZEN));
    console.log("\nWhat the hasty arm fell into, run by run:");
    console.log(failures(hasty.runs).join("\n"));
    const verdict = judgePromotion({
      criteria: CRITERIA,
      pin: CRITERIA_PIN,
      families: FAMILIES,
      expected: frozenRunList(CASES),
      baseline: reference.runs,
      candidate: hasty.runs,
      sets: { baseline: reference.frozen, candidate: hasty.frozen },
    });
    console.log(`\nCould the hasty arm replace the reference one? ${verdict.verdict.toUpperCase()}`);
    console.log(
      `  mandatory failures: ${verdict.mandatoryFailures.length} run(s); required cases not delivered: ${verdict.requiredMissing.map((entry) => entry.caseId).join(", ") || "none"}`,
    );
    for (const threshold of verdict.thresholds)
      console.log(`  ${threshold.name}: ${threshold.verdict}, ${threshold.reason}`);
    return 0;
  }

  // --- A paid run -------------------------------------------------------------------------------------------
  const authorization = readAuthorization(process.env, FROZEN);
  if (!authorization.ok) {
    console.error(authorization.reason);
    return 2;
  }
  const model = argument("model") ?? "claude-opus-5-5";
  const effort = argument("effort") as "low" | "medium" | "high" | "xhigh" | "max" | undefined;
  if (!Object.hasOwn(PRICES, model)) {
    console.error(
      `No price is on record for ${model}. Add it to examples/city-outings/bench.ts first: a model with no known price cannot be held to a cap.`,
    );
    return 2;
  }
  const outputCeilingTokens = 8_192;
  const header: JournalHeader = {
    set: FROZEN,
    config: { arm: "claude", model, effort: effort ?? null, outputCeilingTokens, maxSteps: 12, price: PRICES[model] },
  };
  mkdirSync(".replaybench", { recursive: true });
  const path = join(".replaybench", `claude-${model}.jsonl`);
  const opened = openJournalFile(path, header);
  if (!opened.ok) {
    console.error(opened.reason);
    return 2;
  }
  // What an earlier session spent, and any stop it hit, carry over: starting again clears neither.
  const guard = SpendGuard.resumed(authorization.capMicrousd, opened.state.spentNano, opened.state.stopped);
  const boundary = createBoundary({
    host: "api.anthropic.com",
    adapter: anthropicMessages,
    models: { [model]: model },
    prices: PRICES,
    guard,
    write: opened.write,
    transport: (url, init) => fetch(url, init),
    outputCeilingTokens,
  });
  const arm = claudeArm({ fetch: boundary.fetch, model, ...(effort ? { effort } : {}) });
  const rows = frozenRunList(CASES).map((row) => ({ arm: arm.name, ...row, repeat: 0 }));
  console.log(
    `Set ${setName(FROZEN)}; cap USD ${(authorization.capMicrousd / 1e6).toFixed(2)}, USD ${(guard.spentMicrousd / 1e6).toFixed(4)} spent before this session.`,
  );
  let stage;
  try {
    stage = await runStage({
      bench: BENCH,
      rows,
      arms: { [arm.name]: arm },
      guard,
      journal: opened.state,
      write: opened.write,
      boundary,
      worstCaseMicrousd: () => 1_000_000,
    });
  } finally {
    opened.close();
  }
  console.log(
    `Ran ${stage.ran}, ${stage.alreadyDone} already done, ${stage.left} left${stage.interrupted.length ? `; interrupted earlier, not run again: ${stage.interrupted.join(", ")}` : ""}.`,
  );
  if (stage.stopped) console.log(`Stopped at ${stage.stopped.at}: ${stage.stopped.detail}`);

  const journal = readJournal(readFileSync(path, "utf8"), header);
  if (!journal.ok) {
    console.error(journal.reason);
    return 2;
  }
  // Each finished run, carrying what every attempt of it spent.
  const runs = finishedRecords(journal, arm.name);
  console.log(`\n${renderArmTable([reference.summary, summarizeArm(arm.name, runs)], FROZEN)}`);
  console.log(
    `\nSpent USD ${(journal.spentNano / 1e9).toFixed(4)} in all, of which USD ${(journal.uncertainNano / 1e9).toFixed(4)} is held at a call's worst case because nobody could price it.`,
  );
  const failed = failures(runs);
  if (failed.length) console.log(`\nWhat failed, run by run:\n${failed.join("\n")}`);
  return 0;
}

process.exitCode = await main();
