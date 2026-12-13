import { comparison } from "./bench.js";
import { pagingStudy } from "./paging.js";

const flags = process.argv.slice(2);
if (flags.some((arg) => arg !== "--json" && arg !== "--pages")) {
  console.error("Use npm run retrieval -- [--pages] [--json]");
  process.exit(2);
}

function columns(headings: string[], rows: (string | number)[][]) {
  const widths = headings.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  for (const row of [headings, ...rows]) {
    console.log(row.map((x, i) => (i === 0 ? String(x).padEnd(widths[i]) : String(x).padStart(widths[i]))).join("  "));
  }
}

if (flags.includes("--pages")) {
  const pages = await pagingStudy();
  if (flags.includes("--json")) console.log(JSON.stringify(pages, null, 2));
  else {
    console.log("Separate follow-up: 19 scripted requests, two notes per page.");
    console.log("Three calls maximum, including timeouts. No model calls.");
    columns(
      ["Rule", "Pass", "Value", "Conflict", "Empty", "Wrong", "Unproven", "Open", "Calls"],
      pages.policies.map(({ name, summary: s }) => [
        name,
        s.pass,
        s.answer,
        s.conflict,
        s.empty,
        s.wrong,
        s.unproven,
        s.unresolved,
        s.calls,
      ]),
    );
    console.log("Unproven = right number without all pages. Open = unresolved.");
    console.log("\nFollow the calls when service or the manual changes");
    const retry = pages.policies.find((p) => p.name === "retry-once")!;
    for (const id of ["once-3-agree", "once-3-conflict", "once-5-agree", "changed-3-agree"]) {
      const row = retry.rows.find((r) => r.id === id)!;
      const d = row.decision;
      const result =
        d.kind === "unresolved"
          ? "open (" + d.reason + ")"
          : d.kind === "conflict"
            ? "conflict " + d.refs.join(" vs ")
            : d.kind === "answer"
              ? d.seconds + " s, " + d.ref
              : "empty";
      const steps = row.calls.map((c) =>
        c.status === "unavailable" ? "timeout" : c.revision !== 2 ? "new revision" : c.refs.join("+"),
      );
      console.log("  " + id.padEnd(17) + "  " + steps.join(" -> ") + "  |  " + result);
    }
    console.log("Inspect every request with npm run --silent retrieval -- --pages --json");
  }
} else {
  const report = await comparison();
  if (flags.includes("--json")) console.log(JSON.stringify(report, null, 2));
  else {
    console.log("Nine fictional cameras, two revisions. No model calls.");
    console.log("Four planned policies. The fifth was added after seeing the conflict.");
    console.log("That rule can withhold a good answer when three sources agree.");
    columns(
      ["Policy", "Pass", "Stale", "Right*", "Missed", "Abstained", "Overreach"],
      report.policies.map(({ name, summary: s }) => [
        name,
        s.passed + "/" + s.requests,
        s.stale,
        s.rightValueWrongSource,
        s.missed,
        s.abstainedCorrectly,
        s.shouldHaveAbstained,
      ]),
    );
    console.log("* Right value, stale source. Missed = a supported answer was withheld.");
    console.log("Abstained = correctly declined. Overreach = should have declined.");
    for (const id of ["Dune-2", "Iris-2"]) {
      console.log(id);
      for (const { name, rows } of report.policies) {
        const row = rows.find((r) => r.id === id)!;
        const result = row.outcome ? row.outcome.seconds + " s from " + row.outcome.ref : "abstain";
        console.log(
          ["  " + name.padEnd(16), result.padEnd(13), row.pass ? "pass" : "fail " + row.failedChecks.join(", ")].join(
            "  ",
          ),
        );
      }
    }
    console.log("Read the calls and evidence with npm run --silent retrieval -- --json");
    console.log("Try a second page with npm run retrieval -- --pages");
  }
}
