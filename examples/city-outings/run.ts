// The example, from the command line.
//
//   npm run example
//       The two scripted arms, free: the results table, what each hasty run fell into, and whether
//       the hasty arm could replace the reference one under the frozen criteria.
//
//   REPLAYBENCH_CAP_USD=2 REPLAYBENCH_SET=1.0.0:<digest> npm run example -- --arm claude [--model <id>] [--effort <level>]
//       A paid run of Claude over the whole set, held to the cap you give, with every call journaled in
//       .replaybench/. The cap is a limit, not a promise to finish: when it is reached the stage stops,
//       and a run it cut short is on file as incomplete. So is a run whose call the API refused once
//       the SDK stopped retrying (a refused key, a spent credit, a rate limit, an outage), or that got
//       no answer: the stage stops there. Stop it at any point and start it again (with a larger cap,
//       if the cap stopped it): it resumes, never pays for a finished run twice, makes a run that was
//       cut short again from its start, and leaves interrupted runs for you to decide on.
//       The Anthropic SDK finds your credentials the usual way (ANTHROPIC_API_KEY, or a profile from
//       `ant auth login`). They are checked with a free request before anything is held, which also
//       renews a saved login that has expired: during the run only model calls may leave.
//
//   npm run example -- --regrade <journal>
//       Grades the finished runs of a journal again with the checks as they are now, free: every
//       recorded tool call is made again against the town first, and a transcript the town no longer
//       answers the same way is refused. Every record it grades is marked as graded again.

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
  regrade,
  renderArmTable,
  runArm,
  runStage,
  setName,
  SpendGuard,
  summarizeArm,
  validateCases,
  VERSION,
  type JournalHeader,
  type RunRecord,
} from "../../src/index.js";
import { explainDecision, recordedDecision } from "./decision.js";
import { CLAUDE_ARM_CODE, claudeArm } from "./arms/claude.js";
import { hastyArm, referenceArm } from "./arms/scripted.js";
import { BENCH, BENCH_CODE } from "./bench.js";
import { CASES, FROZEN, WORLDS } from "./cases.js";
import { checkCredentials } from "./credentials.js";
import { CRITERIA, CRITERIA_PIN, FAMILIES } from "./criteria.js";
import { PRICES } from "./prices.js";

/** The one host a paid run, and the check of its credentials, may reach. */
const HOST = "api.anthropic.com";

/** The value after `--name`, null when the flag is there with nothing after it, undefined when it is not there. */
const argument = (name: string): string | null | undefined => {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  return value === undefined || value.startsWith("--") ? null : value;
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

  // --- Recorded runs, graded again --------------------------------------------------------------------------
  const transcripts = argument("regrade");
  if (transcripts !== undefined) {
    if (transcripts === null) {
      console.error("--regrade needs the journal to grade again: npm run example -- --regrade <journal>");
      return 2;
    }
    let text: string;
    try {
      text = readFileSync(transcripts, "utf8");
    } catch (error) {
      console.error(`The journal ${transcripts} cannot be read: ${(error as Error).message}`);
      return 2;
    }
    const read = readJournal(text);
    if (!read.ok) {
      console.error(read.reason);
      return 2;
    }
    const arms = [...new Set(read.results.filter((entry) => !entry.incomplete).map((entry) => entry.arm))];
    const summaries = [];
    const decisions: string[] = [];
    let changed = 0;
    for (const arm of arms) {
      const graded = regrade(BENCH, read, { arm });
      if (!graded.ok) {
        console.error(graded.reason);
        return 2;
      }
      changed += graded.changed;
      summaries.push(summarizeArm(arm, graded.runs));
      decisions.push(
        arm + " — diagnostic on finished runs only — " + explainDecision(recordedDecision(reference.runs, graded.runs)),
      );
    }
    const first = read.header?.code.bench ?? "unknown";
    console.log(
      `Graded again from ${transcripts}: runs first graded by ${first.slice(0, 12)} (replaybench ${read.header?.code.replaybench ?? "unknown"}), ` +
        `now by ${BENCH_CODE.slice(0, 12)} (replaybench ${VERSION}); ${changed} verdict(s) differ from the ones on file. Nothing was written.`,
    );
    console.log(`\n${renderArmTable([reference.summary, ...summaries], FROZEN)}`);
    for (const line of decisions) console.log(line);
    return 0;
  }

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
  const effort = (argument("effort") ?? undefined) as "low" | "medium" | "high" | "xhigh" | "max" | undefined;
  if (!Object.hasOwn(PRICES, model)) {
    console.error(
      `No price is on record for ${model}. Add it to examples/city-outings/prices.ts first: a model with no known price cannot be held to a cap.`,
    );
    return 2;
  }
  // The credentials are checked before anything is held or journaled (`credentials.ts`), on the run's
  // own host: that also renews a saved login, which the boundary would refuse once the run starts.
  const credentials = await checkCredentials(model, { host: HOST });
  if (!credentials.ok) {
    console.error(credentials.reason);
    return 2;
  }
  const outputCeilingTokens = 8_192;
  const header: JournalHeader = {
    set: FROZEN,
    code: { bench: BENCH_CODE, arm: CLAUDE_ARM_CODE },
    config: { arm: "claude", model, effort: effort ?? null, outputCeilingTokens, maxSteps: 12, price: PRICES[model] },
  };
  mkdirSync(".replaybench", { recursive: true });
  const path = join(".replaybench", `${model}.jsonl`);
  const opened = openJournalFile(path, header);
  if (!opened.ok) {
    console.error(opened.reason);
    return 2;
  }
  // What an earlier session spent, and any stop it hit, carry over: starting again clears neither.
  const guard = SpendGuard.resumed(authorization.capMicrousd, opened.state.spentNano, opened.state.stopped);
  const boundary = createBoundary({
    host: HOST,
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
      // Each run starts when there is room for one call; the cap itself is held call by call.
      boundary,
    });
  } finally {
    opened.close();
  }
  console.log(
    `Ran ${stage.ran}, ${stage.alreadyDone} already done, ${stage.left} left${stage.interrupted.length ? `; interrupted earlier, not run again: ${stage.interrupted.join(", ")}` : ""}.`,
  );
  if (stage.stopped) console.log(`Stopped at ${stage.stopped.at}: ${stage.stopped.detail}`);
  if (stage.stopped?.reason === "boundary_refused")
    console.log(
      "If the SDK was renewing a saved login that expired, start it again: the credentials are checked first, which renews it.",
    );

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
