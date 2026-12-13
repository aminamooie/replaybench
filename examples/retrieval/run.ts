import { comparison } from "./bench.js";
if (process.argv.slice(2).some((arg) => arg !== "--json")) {
  console.error("Use npm run retrieval -- [--json]");
  process.exit(2);
}
const report = await comparison();
if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
else {
  console.log("Nine fictional cameras, two revisions. No model calls.");
  console.log("Four planned policies, then require-complete added after seeing the missed conflict.");
  console.log("That fifth rule can withhold a good answer when three sources agree.");
  console.table(
    report.policies.map(({ name, summary: s }) => ({
      policy: name,
      pass: s.passed + "/" + s.requests,
      stale: s.stale,
      "right value, stale": s.rightValueWrongSource,
      "missed answers": s.missed,
      "correct abstentions": s.abstainedCorrectly,
      "should abstain": s.shouldHaveAbstained,
    })),
  );
  for (const id of ["Dune-2", "Iris-2"]) {
    console.log(id);
    for (const { name, rows } of report.policies) {
      const row = rows.find((r) => r.id === id)!;
      const result = row.outcome ? row.outcome.seconds + " s from " + row.outcome.ref : "abstain";
      console.log(
        "  " + name.padEnd(14) + result.padEnd(15) + (row.pass ? "pass" : "fail " + row.failedChecks.join(", ")),
      );
    }
  }
  console.log("Read the calls and evidence with npm run --silent retrieval -- --json");
}
