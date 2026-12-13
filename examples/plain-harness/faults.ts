// Controlled fault demonstrations: the same scripted agents, under the same faults, through a
// deliberately minimal baseline (`plain.ts`) and through replaybench. Every number is what the runs
// themselves gave.
//
//   0  nothing wrong, the control: the two harnesses have to judge every run alike
//   1  right answers the agent never checked
//   2  a check loosened between the baseline's runs and the candidate's
//   3  the process killed in the middle of a paid call, then started again under a cap
//   4  the provider overloaded for one run, on both of the SDK's tries
//   5  a cap that runs out, with nothing else wrong
//
// The paid ones run the scripted agent (`agents.ts`) against the scripted provider (`provider.ts`): free,
// and nothing is sent anywhere. In the third, each harness runs in a process of its own, which is
// killed with SIGKILL while it waits for a call's answer; the provider, in this process, bills the call
// it received. The cap there is a whole number of calls, so without the crash the plain harness would
// end at the cap exactly.

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  finishedRecords,
  frozenRunList,
  headerLine,
  isDelivered,
  judgePromotion,
  readJournal,
  regrade,
  runArm,
  runStage,
  SpendGuard,
  type JournalHeader,
  type JournalState,
  type RunRecord,
} from "../../src/index.js";
import { hastyArm, referenceArm } from "../city-outings/arms/scripted.js";
import { BENCH } from "../city-outings/bench.js";
import { CASES, FROZEN } from "../city-outings/cases.js";
import { CHECKS } from "../city-outings/checks.js";
import { CRITERIA, CRITERIA_PIN, FAMILIES } from "../city-outings/criteria.js";
import { luckyArm } from "./agents.js";
import { LENIENT_BENCH, LENIENT_CHECKS } from "./lenient-checks.js";
import { PAID_HEADER, startPlain, startReplaybench } from "./paid.js";
import { plainPromotes, readPlain, runPlain, type PlainRun } from "./plain.js";
import { answered, CALL_MICROUSD, overloaded, scripted, startProvider, type Provider } from "./provider.js";

export interface FaultRow {
  wrong: string;
  happened: string;
  plain: string;
  replaybench: string;
}

/** The numbers the rows state, as numbers, for the README's figures (`figures.ts`): the same run gives
 * both, so the figures cannot say anything the table doesn't. Money is in micro-dollars. */
export interface FaultFacts {
  /** Runs in the set: every case in every wording, once. */
  runs: number;
  /** How many runs, of both arms, the two harnesses judged alike with nothing injected. */
  control: { alike: number; of: number };
  /** Right answers the agent never checked. */
  unchecked: { baselineDelivered: number; baselinePromotes: boolean; unbacked: number; gate: string };
  /** A check loosened between the baseline's runs and the candidate's. */
  loosened: { baselineDelivered: number; baselinePromotes: boolean; gate: string; regradedDelivered: number };
  /** The process killed in the middle of a paid call, then started again. */
  crash: {
    capMicrousd: number;
    killed: {
      baselineBilledMicrousd: number;
      baselineRecordedMicrousd: number;
      replaybenchBilledMicrousd: number;
      replaybenchRecordedMicrousd: number;
      replaybenchUnknownMicrousd: number;
    };
    restarted: {
      baselineBilledMicrousd: number;
      baselineRecordedMicrousd: number;
      baselineRuns: number;
      replaybenchBilledMicrousd: number;
      replaybenchRecordedMicrousd: number;
      replaybenchRuns: number;
    };
  };
  /** The provider overloaded for one run. */
  overloaded: { baselineDelivered: number; replaybenchFiled: string | null; replaybenchDelivered: number };
  /** A cap that runs out, with nothing else wrong. */
  capRunsOut: {
    capMicrousd: number;
    callMicrousd: number;
    baselineBilledMicrousd: number;
    replaybenchBilledMicrousd: number;
    replaybenchHeldMicrousd: number;
  };
}

export interface FaultReport {
  rows: FaultRow[];
  facts: FaultFacts;
}

const LIST = frozenRunList(CASES);
const RUNS = LIST.length;
const clock = () => 0;
const usd = (microusd: number): string => `$${(microusd / 1_000_000).toFixed(4)}`;
const delivered = (runs: readonly PlainRun[]): number => runs.filter((run) => run.delivered).length;
const deliveredRb = (runs: readonly RunRecord[]): number => runs.filter(isDelivered).length;
const versus = (cap: number, billed: number): string =>
  billed > cap ? `over the cap by ${usd(billed - cap)}` : "within the cap";

const CHILD = fileURLToPath(new URL("./paid-child.ts", import.meta.url));
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** One start of a paid stage in a process of its own; killed while it waits for its nth call, if one is given. */
async function child(provider: Provider, args: Array<string | number>, killOnCall?: number): Promise<void> {
  const started = spawn(process.execPath, ["--import", "tsx", CHILD, ...args.map(String)], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "pipe"],
  });
  if (killOnCall !== undefined) provider.killOnCall(killOnCall, started);
  let said = "";
  started.stderr.on("data", (chunk) => (said += String(chunk)));
  const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve, reject) => {
    started.once("error", reject);
    started.once("close", (exitCode, exitSignal) => resolve([exitCode, exitSignal]));
  });
  if (killOnCall !== undefined ? signal !== "SIGKILL" : code !== 0)
    throw new Error(`The ${String(args[0])} stage ended with ${signal ?? `code ${code}`}, not as meant: ${said}`);
}

function journalAt(file: string, header: JournalHeader): JournalState {
  const read = readJournal(readFileSync(file, "utf8"), header);
  if (!read.ok) throw new Error(read.reason);
  return read;
}

export async function runFaults(): Promise<FaultReport> {
  const folder = mkdtempSync(path.join(os.tmpdir(), "replaybench-faults-"));
  const at = (name: string): string => path.join(folder, name);
  const rows: FaultRow[] = [];
  let control!: FaultFacts["control"];
  let unchecked!: FaultFacts["unchecked"];
  let loosened!: FaultFacts["loosened"];
  let crash!: FaultFacts["crash"];
  let overloadedFacts!: FaultFacts["overloaded"];
  let capRunsOut!: FaultFacts["capRunsOut"];
  try {
    // 0. The control. -----------------------------------------------------------------------------------------
    const rbReference = await runArm(BENCH, referenceArm, { clock });
    const rbHasty = await runArm(BENCH, hastyArm, { clock });
    await runPlain(referenceArm, { checks: CHECKS, file: at("reference.jsonl") });
    await runPlain(hastyArm, { checks: CHECKS, file: at("hasty.jsonl") });
    const plainReference = readPlain(at("reference.jsonl")).runs;
    const plainHasty = readPlain(at("hasty.jsonl")).runs;
    // Every run the two harnesses judge differently, with the checks replaybench failed it on.
    const unlike = (records: readonly RunRecord[], runs: readonly PlainRun[], arm: string): string[] =>
      records
        .filter(
          (record) =>
            runs.find((run) => run.key === `${arm}|${record.caseId}|${record.wording}`)?.delivered !==
            isDelivered(record),
        )
        .map(
          (record) => `${arm}'s ${record.caseId}#${record.wording}, which fails only ${record.failedChecks.join(", ")}`,
        );
    const differ = [
      ...unlike(rbReference.runs, plainReference, "reference"),
      ...unlike(rbHasty.runs, plainHasty, "hasty"),
    ];
    control = { alike: 2 * RUNS - differ.length, of: 2 * RUNS };
    rows.push({
      wrong: "No fault injected (the control)",
      happened: "reference is careful; hasty walks into every trap",
      plain: `reference ${delivered(plainReference)} of ${RUNS} delivered, hasty ${delivered(plainHasty)} of ${RUNS}`,
      replaybench:
        `reference ${deliveredRb(rbReference.runs)} of ${RUNS}, hasty ${deliveredRb(rbHasty.runs)} of ${RUNS}: ` +
        `${2 * RUNS - differ.length} of ${2 * RUNS} runs judged alike` +
        (differ.length ? `; not ${differ.join("; nor ")}` : ""),
    });

    // 1. Right answers the agent never checked. -----------------------------------------------------------------
    const rbLucky = await runArm(BENCH, luckyArm, { clock });
    const luckyGate = judgePromotion({
      criteria: CRITERIA,
      pin: CRITERIA_PIN,
      families: FAMILIES,
      expected: LIST,
      baseline: rbReference.runs,
      candidate: rbLucky.runs,
      sets: { baseline: FROZEN, candidate: FROZEN },
    });
    const unbacked = rbLucky.runs.filter((run) => run.failedChecks.includes("open_claims_backed")).length;
    await runPlain(luckyArm, { checks: CHECKS, file: at("lucky.jsonl") });
    const plainLucky = readPlain(at("lucky.jsonl")).runs;
    unchecked = {
      baselineDelivered: delivered(plainLucky),
      baselinePromotes: plainPromotes(plainReference, plainLucky),
      unbacked,
      gate: luckyGate.verdict,
    };
    rows.push({
      wrong: "Right answers the agent never checked",
      happened: "lucky gives the reference's own answers, with no hours lookup in the run",
      plain: `lucky ${delivered(plainLucky)} of ${RUNS} delivered: ${plainPromotes(plainReference, plainLucky) ? "it replaces the reference" : "it does not replace the reference"}`,
      replaybench: `${unbacked} of ${RUNS} runs fail open_claims_backed; the gate: ${luckyGate.verdict.toUpperCase()}`,
    });

    // 2. A check loosened between the baseline's runs and the candidate's. ----------------------------------
    const loosenedHeader: JournalHeader = {
      set: FROZEN,
      code: { bench: LENIENT_BENCH.code, arm: hastyArm.code ?? null },
      config: { demo: "plain-harness" },
    };
    const lines = [headerLine(loosenedHeader)];
    const text = (): string => lines.map((line) => `${line}\n`).join("");
    const before = readJournal(text(), loosenedHeader);
    if (!before.ok) throw new Error(before.reason);
    await runStage({
      bench: LENIENT_BENCH,
      rows: LIST.map((row) => ({ arm: "hasty", ...row, repeat: 0 })),
      arms: { hasty: hastyArm },
      guard: new SpendGuard(1),
      journal: before,
      write: (line) => {
        lines.push(line);
      },
      worstCaseMicrousd: () => 0,
      clock,
    });
    const onFile = readJournal(text(), loosenedHeader);
    if (!onFile.ok) throw new Error(onFile.reason);
    const loosenedGate = judgePromotion({
      criteria: CRITERIA,
      pin: CRITERIA_PIN,
      families: FAMILIES,
      expected: LIST,
      baseline: rbReference.runs,
      candidate: finishedRecords(onFile, "hasty"),
      sets: { baseline: FROZEN, candidate: FROZEN },
    });
    const regraded = regrade(BENCH, onFile, { arm: "hasty" });
    if (!regraded.ok) throw new Error(regraded.reason);
    await runPlain(hastyArm, { checks: LENIENT_CHECKS, file: at("hasty-loosened.jsonl") });
    const plainLoosened = readPlain(at("hasty-loosened.jsonl")).runs;
    const asMany = delivered(plainLoosened) >= delivered(plainReference) ? "as many as" : "fewer than";
    loosened = {
      baselineDelivered: delivered(plainLoosened),
      baselinePromotes: plainPromotes(plainReference, plainLoosened),
      gate: loosenedGate.verdict,
      regradedDelivered: deliveredRb(regraded.runs),
    };
    rows.push({
      wrong: "A check loosened between the baseline's runs and the candidate's",
      happened: "hasty is graded by checks that always pass, the reference by the example's own",
      plain: `hasty ${delivered(plainLoosened)} of ${RUNS} delivered, ${asMany} the reference: ${plainPromotes(plainReference, plainLoosened) ? "it replaces the reference" : "it does not replace the reference"}`,
      replaybench: `the gate: ${loosenedGate.verdict.toUpperCase()}, graded by different code; graded again with the reference's checks, hasty delivers ${deliveredRb(regraded.runs)} of ${RUNS}`,
    });

    // 3. The process killed in the middle of a paid call, then started again under a cap. -----------------------
    const cap = 15 * CALL_MICROUSD;
    const killOnCall = 5;
    const provider = await startProvider();
    try {
      const plainFile = at("paid-plain.jsonl");
      provider.reset();
      await child(provider, ["plain", plainFile, provider.port, cap], killOnCall);
      const plainKilled = { recorded: readPlain(plainFile), billed: provider.billedMicrousd() };
      await child(provider, ["plain", plainFile, provider.port, cap]);
      const plainEnd = { recorded: readPlain(plainFile), billed: provider.billedMicrousd() };

      const journal = at("paid-replaybench.jsonl");
      provider.reset();
      await child(provider, ["replaybench", journal, provider.port, cap], killOnCall);
      const rbKilled = { state: journalAt(journal, PAID_HEADER), billed: provider.billedMicrousd() };
      await child(provider, ["replaybench", journal, provider.port, cap, "again"]);
      const rbEnd = { state: journalAt(journal, PAID_HEADER), billed: provider.billedMicrousd() };

      const billedAlike = plainKilled.billed === rbKilled.billed;
      crash = {
        capMicrousd: cap,
        killed: {
          baselineBilledMicrousd: plainKilled.billed,
          baselineRecordedMicrousd: plainKilled.recorded.spentMicrousd,
          replaybenchBilledMicrousd: rbKilled.billed,
          replaybenchRecordedMicrousd: rbKilled.state.spentNano / 1_000,
          replaybenchUnknownMicrousd: rbKilled.state.uncertainNano / 1_000,
        },
        restarted: {
          baselineBilledMicrousd: plainEnd.billed,
          baselineRecordedMicrousd: plainEnd.recorded.spentMicrousd,
          baselineRuns: plainEnd.recorded.runs.length,
          replaybenchBilledMicrousd: rbEnd.billed,
          replaybenchRecordedMicrousd: rbEnd.state.spentNano / 1_000,
          replaybenchRuns: rbEnd.state.done.size,
        },
      };
      rows.push({
        wrong: `The process killed in the middle of a paid call, under a ${usd(cap)} cap`,
        happened: billedAlike
          ? `the provider ran and billed ${Math.round(plainKilled.billed / CALL_MICROUSD)} calls, ${usd(plainKilled.billed)}`
          : `the provider billed ${usd(plainKilled.billed)} (plain) and ${usd(rbKilled.billed)} (replaybench)`,
        plain: `records ${plainKilled.recorded.calls} calls, ${usd(plainKilled.recorded.spentMicrousd)}: the call in flight is missing`,
        replaybench: `records ${usd(rbKilled.state.spentNano / 1_000)}: the call in flight at the most it could cost (${usd(rbKilled.state.uncertainNano / 1_000)}), marked as not known`,
      });
      rows.push({
        wrong: "Then started again",
        happened: `the provider billed ${usd(plainEnd.billed)} to the baseline, ${usd(rbEnd.billed)} to replaybench`,
        plain: `records ${usd(plainEnd.recorded.spentMicrousd)}, billed ${usd(plainEnd.billed)}: ${versus(cap, plainEnd.billed)}; ${plainEnd.recorded.runs.length} runs made`,
        replaybench: `the interrupted run made again on your say-so (it never decides that alone): records ${usd(rbEnd.state.spentNano / 1_000)}, billed ${usd(rbEnd.billed)}: ${versus(cap, rbEnd.billed)}; ${rbEnd.state.done.size} runs made, since a call is sent only when the most it could cost fits`,
      });
    } finally {
      await provider.close();
    }

    // 4. The provider overloaded for one run, on both of the SDK's tries. -----------------------------------
    const plenty = 10_000_000;
    const outage = (call: number): Response => (call === 4 || call === 5 ? overloaded() : answered());
    const plainFile4 = at("overloaded-plain.jsonl");
    await startPlain(plainFile4, scripted(outage).transport, plenty);
    await startPlain(plainFile4, scripted(answered).transport, plenty);
    const journal4 = at("overloaded-replaybench.jsonl");
    await startReplaybench(journal4, scripted(outage).transport, plenty);
    const filed = journalAt(journal4, PAID_HEADER).results.find((entry) => entry.incomplete)?.incomplete;
    await startReplaybench(journal4, scripted(answered).transport, plenty);
    const made4 = finishedRecords(journalAt(journal4, PAID_HEADER), "agent");
    overloadedFacts = {
      baselineDelivered: delivered(readPlain(plainFile4).runs),
      replaybenchFiled: filed ?? null,
      replaybenchDelivered: deliveredRb(made4),
    };
    rows.push({
      wrong: "The provider overloaded for one run (529, on both of the SDK's tries)",
      happened: "nothing was wrong with the agent: answered, it delivers every run",
      plain: `files that run as the agent's failure, and never makes it again: ${delivered(readPlain(plainFile4).runs)} of ${RUNS} delivered`,
      replaybench: `files it as incomplete (${filed ?? "not filed"}) and stops; started again, makes it: ${deliveredRb(made4)} of ${RUNS} delivered`,
    });

    // 5. A cap that runs out, with nothing else wrong. ------------------------------------------------------
    const cap5 = 10.5 * CALL_MICROUSD;
    const plainProvider = scripted(answered);
    await startPlain(at("cap-plain.jsonl"), plainProvider.transport, cap5);
    const rbProvider = scripted(answered);
    await startReplaybench(at("cap-replaybench.jsonl"), rbProvider.transport, cap5);
    const held = Math.max(
      ...[...journalAt(at("cap-replaybench.jsonl"), PAID_HEADER).runs.values()].flatMap((run) =>
        run.calls.map((call) => call.reservedNano / 1_000),
      ),
    );
    capRunsOut = {
      capMicrousd: cap5,
      callMicrousd: CALL_MICROUSD,
      baselineBilledMicrousd: plainProvider.billedMicrousd(),
      replaybenchBilledMicrousd: rbProvider.billedMicrousd(),
      replaybenchHeldMicrousd: held,
    };
    rows.push({
      wrong: "A cap that runs out, with nothing else wrong",
      happened: `a ${usd(cap5)} cap; each call costs ${usd(CALL_MICROUSD)}`,
      plain: `billed ${usd(plainProvider.billedMicrousd())}: ${versus(cap5, plainProvider.billedMicrousd())}, since it checks the cap before a call, not what the call may cost`,
      replaybench: `billed ${usd(rbProvider.billedMicrousd())}: ${versus(cap5, rbProvider.billedMicrousd())}, since it holds what a call may cost (up to ${usd(held)}) before sending it`,
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  return {
    rows,
    facts: { runs: RUNS, control, unchecked, loosened, crash, overloaded: overloadedFacts, capRunsOut },
  };
}

const cell = (text: string): string => text.replaceAll("|", "\\|");

export const renderFaults = (rows: readonly FaultRow[]): string =>
  [
    "| What went wrong | What really happened | Minimal baseline | replaybench |",
    "|---|---|---|---|",
    ...rows.map((row) => `| ${[row.wrong, row.happened, row.plain, row.replaybench].map(cell).join(" | ")} |`),
  ].join("\n");
