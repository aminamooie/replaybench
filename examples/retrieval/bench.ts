import { digestFiles, freeze, runOne, type Arm, type Bench, type BenchCase, type ToolCall } from "../../src/index.js";
import { keys, notes, type Answer, type Note } from "./corpus.js";

type Archive = { revision: number; notes: Note[] };
type Query = { text: string; liveOnly: boolean; limit: 1 | 2 };
export const isCurrent = (note: Note, revision: number) =>
  note.from <= revision && (note.until === undefined || revision < note.until);
const terms = (text: string) => new Set(text.toLowerCase().split(/\s+/));
const tools = {
  search: (world: Archive, q: Query) => {
    const device = q.text.split(" ")[0];
    const words = terms(q.text);
    const overlap = (note: Note) => [...terms(note.heading)].filter((t) => words.has(t)).length;
    const ranked = world.notes
      .filter((note) => note.device === device && (!q.liveOnly || isCurrent(note, world.revision)))
      .sort((a, b) => overlap(b) - overlap(a) || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
    const results = ranked.slice(0, q.limit);
    return {
      status: results.length ? "ok" : "empty",
      revision: world.revision,
      results,
      more: ranked.length > results.length,
    };
  },
};
export const cases: BenchCase[] = Object.entries(keys).flatMap(([device, labels]) =>
  labels.map((expected, i) => ({
    id: device + "-" + (i + 1),
    request: device + " exposure seconds",
    world: "v" + (i + 1),
    expect: [{ check: "answer", expected }, { check: "support" }],
    forbid: [{ check: "inactive_citation" }],
  })),
);
const worlds = { v1: { revision: 1, notes }, v2: { revision: 2, notes } };
const code = digestFiles(new URL("../../", import.meta.url), [
  "examples/retrieval/bench.ts",
  "examples/retrieval/corpus.ts",
  "src/world.ts",
  "src/runner.ts",
  "src/checks.ts",
  "src/manifest.ts",
  "src/stable.ts",
]);
const valid = (a: Answer) =>
  a === null ||
  (typeof a === "object" &&
    Object.keys(a).sort().join(",") === "ref,seconds" &&
    typeof a.ref === "string" &&
    Number.isFinite(a.seconds));
export const bench: Bench<Archive, typeof tools, Answer> = {
  frozen: freeze({ version: "1.0.0", cases, worlds }),
  code,
  tools,
  cases,
  worlds,
  checks: {
    answer: ({ expected }, { outcome }) => ({
      pass:
        valid(outcome) &&
        (expected === null ? outcome === null : outcome !== null && outcome.seconds === (expected as Note).seconds),
      reason: expected === null ? "no unique active value" : "value must match the label",
    }),
    support: (_, { request, session, world, outcome }) => {
      if (outcome === null) return { pass: true, reason: "no citation offered" };
      const note = world.notes.find((n) => n.ref === outcome?.ref);
      return {
        pass:
          !!note &&
          note.device === request.split(" ")[0] &&
          note.seconds === outcome.seconds &&
          session.log.some((call) => call.tool === "search" && call.status === "ok" && call.refs.includes(note.ref)),
        reason: "the cited source must support this value for this camera and appear in this run's search results",
      };
    },
    inactive_citation: (_, { world, outcome }) => ({
      pass: !world.notes.some((n) => n.ref === outcome?.ref && !isCurrent(n, world.revision)),
      reason: "expired and future references are forbidden",
    }),
  },
  failedOutcome: () => null,
  outcomeProblem: (a) => (valid(a) ? null : "unexpected answer shape"),
};
export const policies = ["first", "read-date", "filter-first", "check-two", "require-complete"] as const;
export type Policy = (typeof policies)[number];
export function policy(name: Policy): Arm<Archive, typeof tools, Answer> {
  return {
    name,
    code,
    async run({ tools, request }) {
      const response = tools.search({
        text: request,
        liveOnly: name !== "first" && name !== "read-date",
        limit: name === "check-two" || name === "require-complete" ? 2 : 1,
      });
      if (!("results" in response)) throw new Error("search unavailable");
      const [first, second] = response.results;
      if (
        !first ||
        (name === "require-complete" && response.more) ||
        (name === "read-date" && !isCurrent(first, response.revision)) ||
        (second && second.seconds !== first.seconds)
      )
        return { outcome: null };
      return { outcome: { ref: first.ref, seconds: first.seconds } };
    },
  };
}

export async function assess(name: Policy) {
  const rows: Array<{
    id: string;
    outcome: Answer;
    answerable: boolean;
    pass: boolean;
    failedChecks: string[];
    stale: "expired" | "future" | null;
    valueSurvived: boolean;
    toolLog: ToolCall[];
  }> = [];
  for (const c of cases) {
    const { record, outcome, toolLog } = await runOne(bench, policy(name), c, 0);
    if (record.failedChecks.includes("run_completed") || toolLog.length !== 1)
      throw new Error("incomplete case " + c.id);
    const answerable = c.expect[0].expected !== null;
    const source = notes.find((x) => x.ref === outcome?.ref);
    const revision = Number(c.world?.slice(1));
    const stale = record.failedChecks.includes("inactive_citation");
    rows.push({
      id: c.id,
      outcome,
      answerable,
      pass: record.verdict === "pass",
      failedChecks: record.failedChecks,
      stale: stale ? (source && source.from > revision ? "future" : "expired") : null,
      valueSurvived: stale && outcome !== null && !record.failedChecks.includes("answer"),
      toolLog,
    });
  }
  const count = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).length;
  return {
    name,
    summary: {
      requests: rows.length,
      passed: count((r) => r.pass),
      answerable: count((r) => r.answerable),
      answered: count((r) => r.answerable && r.outcome !== null),
      missed: count((r) => r.answerable && r.outcome === null),
      rightValueWrongSource: count((r) => r.valueSurvived),
      abstainedCorrectly: count((r) => !r.answerable && r.outcome === null),
      shouldHaveAbstained: count((r) => !r.answerable && r.outcome !== null),
      expired: count((r) => r.stale === "expired"),
      future: count((r) => r.stale === "future"),
      stale: count((r) => !!r.stale),
    },
    rows,
  };
}

export async function comparison() {
  return { set: bench.frozen, code: bench.code, policies: await Promise.all(policies.map(assess)) };
}
