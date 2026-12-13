// Offline reproduction of the included integration check. No credential or provider paths.
import { readFileSync } from "node:fs";
import { decideJournal, explainDecision } from "./decision.js";

const flags = process.argv.slice(2);
const fixture = new URL("../../results/smoke-claude-opus-5-5-medium-2026-12-10.jsonl", import.meta.url);
try {
  if (flags.some((x) => x !== "--json" && x !== "--enforce"))
    throw new Error("Use npm run decision -- [--json] [--enforce].");
  const report = await decideJournal(readFileSync(fixture, "utf8"));
  if (flags.includes("--json")) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`Recorded integration check  /  ${report.arm}`);
    console.log(
      `${report.delivered}/${report.runs} delivered  ·  ${report.passedOutright} passed outright  ·  ${report.pendingReader} pending a reader`,
    );
    console.log(
      `${report.modelCalls} recorded model calls  ·  $${(report.spendNanoUsd / 1e9).toFixed(6)} spent in the original run  ·  ${report.changed} changed verdicts`,
    );
    console.log("Timing uses a fresh local script. Its speed and zero model cost are not competitive baselines.");
    console.log(explainDecision(report.decision));
    console.log("Offline replay. No new model calls. The gate does not release anything.");
  }
  if (flags.includes("--enforce") && report.decision.verdict !== "eligible")
    process.exitCode = report.decision.verdict === "blocked" ? 3 : 4;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
