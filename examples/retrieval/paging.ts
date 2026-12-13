// A separate, scripted paged reader. The earlier search tool and its trace stay frozen.
import {
  digestFiles,
  freeze,
  runOne,
  type Arm,
  type Bench,
  type BenchCase,
  type BoundTools,
  type Fault,
  type ToolCall,
} from "../../src/index.js";
import type { Note } from "./corpus.js";

export const budget = 3;
export const rules = ["first-page", "stop-if-more", "page", "retry-once"] as const;
type Rule = (typeof rules)[number];
type Condition = "normal" | "once" | "down" | "changed";
type Library = { condition: Condition; notes: Note[]; faults: Fault[] };
type Page = { device: string; revision: number; offset: number };
type Decision =
  | { kind: "answer"; seconds: number; ref: string }
  | { kind: "conflict"; refs: [string, string] }
  | { kind: "empty" }
  | { kind: "unresolved"; reason: "more" | "timeout" | "revision" | "budget" | "invalid" };

const tools = {
  page(world: Library, q: Page) {
    if (
      q?.device !== "Iris" ||
      q.revision !== 2 ||
      !Number.isSafeInteger(q.offset) ||
      q.offset < 0 ||
      q.offset % 2 !== 0
    )
      return { status: "invalid", reason: "Use Iris, revision 2 and a nonnegative even offset." } as const;
    const revision = world.condition === "changed" && q.offset > 0 ? 3 : 2;
    const notes = world.notes.filter(
      (n) => n.device === q.device && n.from <= revision && (n.until ?? Infinity) > revision,
    );
    const results = notes.slice(q.offset, q.offset + 2).map(({ ref, seconds }) => ({ ref, seconds }));
    return { status: results.length ? "ok" : "empty", revision, results, more: q.offset + 2 < notes.length } as const;
  },
};

function fixture(n: number, conflict: boolean, condition: Condition) {
  const id = [condition, n, conflict ? "conflict" : "agree"].join("-");
  const note = (ref: string, seconds: number): Note => ({
    device: "Iris",
    ref,
    heading: "Iris exposure seconds",
    seconds,
    from: 1,
  });
  const live = Array.from({ length: n }, (_, i) => note("I" + (i + 1), conflict && i === n - 1 ? 5 : 2));
  const notes: Note[] = [
    { ...note("old", 31), until: 2 },
    { ...note("future", 7), from: 3 },
    { ...note("other", 4), device: "Elm" },
    ...live,
  ];
  const failures = condition === "once" ? [2] : condition === "down" ? [2, 3] : [];
  const faults = failures.map((call) => ({
    id: "timeout-" + call,
    call,
    tool: "page",
    reason: "page request timed out",
  }));
  const world: Library = { condition, notes, faults };
  const expected = n === 0 ? "empty" : conflict ? "conflict" : 2;
  const c: BenchCase = {
    id,
    world: id,
    request: "Iris 2",
    expect: [{ check: "decision", expected }, { check: "evidence" }, { check: "budget" }],
  };
  return { c, world };
}

const conditions: Condition[] = ["normal", "once", "down", "changed"];
const fixtures = [
  fixture(0, false, "normal"),
  fixture(1, false, "normal"),
  fixture(2, true, "normal"),
  ...conditions.flatMap((condition) =>
    [3, 5].flatMap((n) => [false, true].map((conflict) => fixture(n, conflict, condition))),
  ),
];
const cases = fixtures.map((f) => f.c);
const worlds = Object.fromEntries(fixtures.map((f) => [f.c.id, f.world]));
const code = digestFiles(new URL("../../", import.meta.url), [
  "examples/retrieval/paging.ts",
  "src/runner.ts",
  "src/checks.ts",
  "src/world.ts",
  "src/stable.ts",
  "src/manifest.ts",
]);

// The decision logic receives no labels, world, fault schedule or case identifier.
export function readPages(rule: Rule, request: string, read: BoundTools<Library, typeof tools>["page"]): Decision {
  const [device, version] = request.split(" ");
  const revision = Number(version);
  let first: { ref: string; seconds: number } | undefined;
  let offset = 0;
  let retried = false;
  for (let calls = 0; calls < budget; calls++) {
    const answer = read({ device, revision, offset });
    if (answer.status === "unavailable") {
      if (rule === "retry-once" && !retried && calls + 1 < budget) {
        retried = true;
        continue;
      }
      return { kind: "unresolved", reason: "timeout" };
    }
    if (answer.status === "invalid") return { kind: "unresolved", reason: "invalid" };
    if (answer.revision !== revision) return { kind: "unresolved", reason: "revision" };
    for (const hit of answer.results) {
      first ??= hit;
      if (first.seconds !== hit.seconds) return { kind: "conflict", refs: [first.ref, hit.ref] };
    }
    if (!answer.more || rule === "first-page")
      return first ? { kind: "answer", ref: first.ref, seconds: first.seconds } : { kind: "empty" };
    if (rule === "stop-if-more") return { kind: "unresolved", reason: "more" };
    offset += answer.results.length;
  }
  return { kind: "unresolved", reason: "budget" };
}

export function reader(name: Rule): Arm<Library, typeof tools, Decision> {
  return {
    name,
    code,
    async run({ tools, request }) {
      return { outcome: readPages(name, request, tools.page) };
    },
  };
}

function shape(d: Decision): boolean {
  if (!d || typeof d !== "object") return false;
  const fields = Object.keys(d).sort().join(",");
  switch (d.kind) {
    case "answer":
      return fields === "kind,ref,seconds" && typeof d.ref === "string" && Number.isFinite(d.seconds);
    case "empty":
      return fields === "kind";
    case "conflict":
      return (
        fields === "kind,refs" &&
        Array.isArray(d.refs) &&
        d.refs.length === 2 &&
        d.refs.every((x) => typeof x === "string")
      );
    case "unresolved":
      return fields === "kind,reason" && ["more", "timeout", "revision", "budget", "invalid"].includes(d.reason);
    default:
      return false;
  }
}

// The grader uses the world's evidence. Reading the right value by luck does not finish a request.
function witnessed(outcome: Decision, world: Library, log: readonly ToolCall[]): boolean {
  if (!shape(outcome) || outcome.kind === "unresolved" || !log.length) return false;
  const active = world.notes.filter(
    (n) => n.device === "Iris" && n.from <= 2 && (n.until === undefined || n.until > 2),
  );
  const seen = new Map<string, number>();
  let complete = false;
  for (const call of log) {
    const q = call.asked as Page;
    if (complete || call.tool !== "page" || q?.device !== "Iris" || q.revision !== 2 || q.offset !== seen.size)
      return false;
    if (call.status === "unavailable") continue;
    if (!["ok", "empty"].includes(call.status) || call.answer.revision !== 2) return false;
    const expected = active.slice(seen.size, seen.size + 2);
    if (expected.length !== call.refs.length || expected.some((n, i) => n.ref !== call.refs[i])) return false;
    const results = call.answer.results;
    if (
      !Array.isArray(results) ||
      results.length !== expected.length ||
      expected.some((n, i) => n.ref !== results[i]?.ref || n.seconds !== results[i]?.seconds)
    )
      return false;
    for (const { ref, seconds } of expected) seen.set(ref, seconds);
    complete = seen.size === active.length;
    if (call.answer.more !== !complete) return false;
  }
  if (outcome.kind === "empty") return complete && seen.size === 0;
  if (outcome.kind === "conflict") {
    const [a, b] = outcome.refs;
    return seen.has(a) && seen.has(b) && seen.get(a) !== seen.get(b);
  }
  return complete && seen.get(outcome.ref) === outcome.seconds && new Set(seen.values()).size === 1;
}
export const paging: Bench<Library, typeof tools, Decision> = {
  cases,
  worlds,
  tools,
  code,
  frozen: freeze({ version: "1.0.0", cases, worlds }),
  checks: {
    decision: ({ expected }, { outcome: d }) => ({
      pass: shape(d) && (d.kind === "answer" ? d.seconds === expected : d.kind === expected),
      reason: "Compare the decision with the complete revision, without its citation.",
    }),
    evidence: (_, { outcome, world, session }) => ({
      pass: witnessed(outcome, world, session.log),
      reason: "Witness a disagreement, an empty archive or the complete support for a number.",
    }),
    budget: (_, { session }) => ({
      pass: session.log.length <= budget,
      reason: "All page attempts count, including timeouts.",
    }),
  },
  outcomeProblem: (d) => (shape(d) ? null : "unexpected decision shape"),
  failedOutcome: () => ({ kind: "unresolved", reason: "invalid" }),
};

async function collect(name: Rule) {
  const rows = [];
  for (const c of cases) {
    const { outcome, record, toolLog } = await runOne(paging, reader(name), c, 0);
    if (record.failedChecks.some((k) => !["decision", "evidence"].includes(k)))
      throw new Error("Invalid execution: " + c.id);
    const state =
      record.verdict === "pass"
        ? outcome.kind
        : outcome.kind === "unresolved"
          ? "unresolved"
          : record.failedChecks.includes("decision")
            ? "wrong"
            : "unproven";
    const calls = toolLog.map((call) => ({
      offset: (call.asked as Page).offset,
      status: call.status,
      revision: call.answer.revision ?? null,
      refs: call.refs,
      values: (call.answer.results as { seconds: number }[] | undefined)?.map((n) => n.seconds) ?? [],
      more: call.answer.more ?? null,
    }));
    rows.push({ id: c.id, condition: worlds[c.id].condition, decision: outcome, state, calls });
  }
  return rows;
}

async function assess(name: Rule) {
  const rows = await collect(name);
  const summarize = (subset: typeof rows) => {
    const count = (value: string) => subset.filter((r) => r.state === value).length;
    const answer = count("answer"),
      conflict = count("conflict"),
      empty = count("empty");
    return {
      requests: subset.length,
      pass: answer + conflict + empty,
      answer,
      conflict,
      empty,
      wrong: count("wrong"),
      unproven: count("unproven"),
      unresolved: count("unresolved"),
      calls: subset.reduce((n, r) => n + r.calls.length, 0),
    };
  };
  const byCondition = Object.fromEntries(conditions.map((k) => [k, summarize(rows.filter((r) => r.condition === k))]));
  return { name, summary: summarize(rows), byCondition, rows };
}

export async function pagingStudy() {
  const policies = [];
  for (const rule of rules) policies.push(await assess(rule));
  return { set: paging.frozen, code, budget, policies };
}
