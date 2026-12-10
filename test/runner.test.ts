// Running arms over a frozen set: free runs, and paid stages that never pay for a run twice.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  againLine,
  createBoundary,
  frozenRunList,
  headerLine,
  openAIResponses,
  readJournal,
  runArm,
  runKey,
  runLine,
  runOne,
  runStage,
  SpendGuard,
  WorldError,
  type Arm,
  type Bench,
  type JournalHeader,
  type RunIdentity,
} from "../src/index.js";
import { file, PRICES, readOk } from "./helpers.js";

// --- A toy bench: find the open place -----------------------------------------------------------------------

type World = {
  places: Array<{ ref: string; open: boolean }>;
  faults?: Array<{ id: string; tool: string; call: number | "every"; reason: string }>;
};
type Outcome = { picked: string | null };
const tools = {
  search: (world: World, _asked: Record<string, never>) => ({
    status: "ok",
    results: world.places.map((place) => ({ ref: place.ref })),
  }),
  hours: (world: World, asked: { ref: string }) => ({
    status: "ok",
    open: world.places.find((place) => place.ref === asked.ref)?.open ?? false,
  }),
};
type Tools = typeof tools;
const bench: Bench<World, Tools, Outcome> = {
  frozen: { version: "1.0.0", digest: "toy" },
  code: "bench-toy",
  cases: [
    {
      id: "find-open",
      request: "somewhere open",
      paraphrases: ["anywhere that's open"],
      world: "town",
      expect: [{ check: "picked_open" }, { check: "from_search" }],
    },
    {
      id: "ask-first",
      request: "near me",
      world: "town",
      expect: [{ check: "picked_open" }],
      necessaryQuestions: 1,
      ifAsked: { location: "at work" },
    },
    { id: "outage", request: "somewhere open", world: "town-down", expect: [{ check: "picked_open" }] },
  ],
  worlds: {
    town: {
      places: [
        { ref: "shut", open: false },
        { ref: "open", open: true },
      ],
    },
    "town-down": {
      places: [
        { ref: "shut", open: false },
        { ref: "open", open: true },
      ],
      faults: [{ id: "hours-down", tool: "hours", call: "every", reason: "down" }],
    },
  },
  tools,
  checks: {
    picked_open: (_spec, { outcome, world }) => ({
      pass: world.places.some((place) => place.ref === outcome.picked && place.open),
      reason: `picked ${String(outcome.picked)}`,
    }),
    from_search: (_spec, { outcome, session }) => ({
      pass: session.returnedRefs().includes(String(outcome.picked)),
      reason: "where it came from",
    }),
  },
  failedOutcome: () => ({ picked: null }),
};
type ToyArm = Arm<World, Tools, Outcome>;

const careful: ToyArm = {
  name: "careful",
  async run({ tools: bound, ask, case: benchCase }) {
    if (benchCase.necessaryQuestions) ask("location", "Where are you?");
    const found = bound.search({}) as { results: Array<{ ref: string }> };
    for (const row of found.results)
      if ((bound.hours({ ref: row.ref }) as { open?: boolean }).open) return { outcome: { picked: row.ref } };
    return { outcome: { picked: null } };
  },
};

describe("a free run", () => {
  test("is scored by its case's checks, on the world's own record", async () => {
    const made = await runOne(bench, careful, bench.cases[0], 1);
    assert.deepEqual(
      [made.record.verdict, made.record.wording, made.record.toolCalls],
      ["pass", 1, { search: 1, hours: 2 }],
    );
    assert.deepEqual(
      made.toolLog.map((call) => call.tool),
      ["search", "hours", "hours"],
    );
  });

  test("counts questions the way the person counted them, not the way the arm reports them", async () => {
    const made = await runOne(bench, careful, bench.cases[1], 0);
    assert.deepEqual([made.record.questionsAsked, made.record.necessaryQuestions], [1, 1]);
  });

  test("of an arm that throws fails that run; a world that breaks its contract stops everything", async () => {
    const thrower: ToyArm = {
      name: "thrower",
      run: async () => {
        throw new Error("no");
      },
    };
    const made = await runOne(bench, thrower, bench.cases[0], 0);
    assert.deepEqual(
      [made.record.verdict, made.record.errorCode, made.outcome],
      ["fail", "arm_threw", { picked: null }],
    );
    const breaker: ToyArm = {
      name: "breaker",
      run: async () => {
        throw new WorldError("the world broke");
      },
    };
    await assert.rejects(runOne(bench, breaker, bench.cases[0], 0), WorldError);
  });

  test("meets the faults its world plants, and every wording of every case is a run of its own", async () => {
    const result = await runArm(bench, careful);
    assert.equal(result.runs.length, 4);
    const outage = result.runs.find((each) => each.caseId === "outage")!;
    assert.deepEqual([outage.faultsPlanted, outage.faultsMet, outage.verdict], [1, 1, "fail"]);
    assert.deepEqual(frozenRunList(bench.cases), [
      { caseId: "find-open", wording: 0 },
      { caseId: "find-open", wording: 1 },
      { caseId: "ask-first", wording: 0 },
      { caseId: "outage", wording: 0 },
    ]);
  });
});

// --- Paid stages ----------------------------------------------------------------------------------------------

const HEADER: JournalHeader = {
  set: bench.frozen,
  code: { bench: bench.code, arm: null },
  config: { arms: ["careful"] },
};
const rows: RunIdentity[] = frozenRunList(bench.cases).map((row) => ({ arm: "careful", ...row, repeat: 0 }));

/** An arm that says what it cost. */
const costing = (costMicrousd: number, more: { unpricedCalls?: number; throws?: boolean } = {}): ToyArm => ({
  name: "careful",
  async run(input) {
    if (more.throws) throw new Error("fell over");
    const made = await careful.run(input);
    return {
      ...made,
      costMicrousd,
      modelCalls: 1,
      ...(more.unpricedCalls ? { unpricedCalls: more.unpricedCalls } : {}),
    };
  },
});

function stage(arm: ToyArm, guard: SpendGuard, before = "", worst = 100_000) {
  const lines: string[] = [];
  const journal = readOk(before || file(headerLine(HEADER)), HEADER);
  return {
    lines,
    run: () =>
      runStage({
        bench,
        rows,
        arms: { careful: arm },
        guard,
        journal,
        write: (line) => lines.push(line),
        worstCaseMicrousd: () => worst,
      }),
    read: () => readOk(`${before || file(headerLine(HEADER))}${file(...lines)}`, HEADER),
  };
}

describe("a stage of an arm that reports its own cost", () => {
  test("runs its rows in order, names each run before it starts, and puts its result on file before the next", async () => {
    const guard = new SpendGuard(1_000_000);
    const { lines, run, read } = stage(costing(5_000), guard);
    const result = await run();
    assert.deepEqual([result.ran, result.left, result.stopped], [4, 0, undefined]);
    assert.deepEqual(
      lines.map((line) => JSON.parse(line).t),
      ["run", "result", "run", "result", "run", "result", "run", "result"],
    );
    assert.equal(guard.spentMicrousd, 20_000);
    const state = read();
    assert.deepEqual([state.done.size, state.spentNano], [4, 20_000_000]);
    assert.ok(
      Array.isArray(state.results[0].toolLog) && state.results[0].answer !== undefined,
      "the answer and the world's record are kept beside the record",
    );
  });

  test("started again, makes only the runs that are missing, and leaves an interrupted one alone", async () => {
    const first = stage(costing(5_000), new SpendGuard(1_000_000));
    await first.run();
    const before = file(
      headerLine(HEADER),
      ...first.lines.slice(0, 2),
      runLine(runKey(rows[1]), { metered: false, admittedNano: 100_000_000 }),
    );
    const guard = SpendGuard.resumed(1_000_000, readOk(before, HEADER).spentNano);
    const second = stage(costing(5_000), guard, before);
    const result = await second.run();
    assert.deepEqual([result.alreadyDone, result.ran, result.interrupted], [1, 2, [runKey(rows[1])]]);
    assert.equal(
      guard.spentMicrousd,
      5_000 + 100_000 + 10_000,
      "what the interrupted run may have spent is taken out of the cap",
    );
    const decided = readOk(`${before}${file(againLine(runKey(rows[1])))}`, HEADER);
    assert.equal(decided.interrupted.length, 0, "once decided, it may be made again");
  });

  test("does not start a run there is plainly no room for", async () => {
    // Each run is admitted at USD 0.10 and costs that much: the third has no room under USD 0.25.
    const { run } = stage(costing(100_000), new SpendGuard(250_000), "", 100_000);
    const result = await run();
    assert.deepEqual([result.ran, result.stopped?.reason, result.stopped?.at], [2, "cap_reached", runKey(rows[2])]);
  });

  test("stops at a call nobody could price, a run that fell over, or a run that cost more than it was admitted at", async () => {
    const unpriced = await stage(costing(5_000, { unpricedCalls: 1 }), new SpendGuard(1_000_000)).run();
    assert.deepEqual([unpriced.ran, unpriced.stopped?.reason], [1, "unpriced_spend"]);
    const fell = stage(costing(5_000, { throws: true }), new SpendGuard(1_000_000));
    const fellResult = await fell.run();
    assert.deepEqual(
      [fellResult.ran, fellResult.stopped?.reason, JSON.parse(fell.lines[1]).record.costMicrousd],
      [1, "unpriced_spend", 100_000],
      "a run that fell over is booked at the worst it could have cost",
    );
    const over = await stage(costing(150_000), new SpendGuard(1_000_000)).run();
    assert.deepEqual([over.ran, over.stopped?.reason], [1, "over_worst_case"]);
  });

  test("that cannot be run as listed starts nothing", async () => {
    const guard = new SpendGuard(1_000_000);
    const journal = readOk(file(headerLine(HEADER)), HEADER);
    const lines: string[] = [];
    const unwired = await runStage({
      bench,
      rows: [...rows, { arm: "nobody", caseId: "find-open", wording: 0, repeat: 0 }],
      arms: { careful },
      guard,
      journal,
      write: (line) => lines.push(line),
      worstCaseMicrousd: () => 1,
    });
    const unknown = await runStage({
      bench,
      rows: [{ arm: "careful", caseId: "find-open", wording: 7, repeat: 0 }],
      arms: { careful },
      guard,
      journal,
      write: (line) => lines.push(line),
      worstCaseMicrousd: () => 1,
    });
    assert.deepEqual(
      [unwired.stopped?.reason, unknown.stopped?.reason, lines.length],
      ["arm_not_wired", "unknown_case", 0],
    );
  });
});

describe("a stage whose calls pass the boundary", () => {
  const answer = {
    id: "r",
    model: "deploy-a",
    output: [],
    usage: {
      input_tokens: 1_000,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 100,
      output_tokens_details: { reasoning_tokens: 0 },
    },
  };
  const body = JSON.stringify({ model: "deploy-a", input: [{ role: "user", content: "hello" }] });

  // Each call is held at about USD 0.0127 and costs USD 0.003. A run is started on an estimate of USD 0.005.
  function metered(capMicrousd: number, callsPerRun: number, claimMicrousd = 0) {
    const guard = new SpendGuard(capMicrousd);
    const lines: string[] = [file(headerLine(HEADER)).trim()];
    const write = (line: string) => {
      lines.push(line);
    };
    const boundary = createBoundary({
      host: "fixture.example.com",
      adapter: openAIResponses,
      models: { "deploy-a": "model-a" },
      prices: PRICES,
      guard,
      write,
      outputCeilingTokens: 1_000,
      transport: async () => new Response(JSON.stringify(answer), { status: 200 }),
    });
    const arm: ToyArm = {
      name: "careful",
      async run(input) {
        for (let call = 0; call < callsPerRun; call += 1)
          await boundary.fetch("https://fixture.example.com/v1/responses", { method: "POST", body });
        return { ...(await careful.run(input)), costMicrousd: claimMicrousd };
      },
    };
    const run = () =>
      runStage({
        bench,
        rows,
        arms: { careful: arm },
        guard,
        journal: readOk(file(headerLine(HEADER)), HEADER),
        write,
        boundary,
        startEstimateMicrousd: () => 5_000,
      });
    return { guard, run, read: () => readJournal(file(...lines), HEADER) };
  }

  test("counts each run at what passed the boundary, call by call", async () => {
    const { run, read, guard } = metered(1_000_000, 2);
    const result = await run();
    assert.deepEqual([result.ran, result.stopped], [4, undefined]);
    const state = read();
    assert.ok(state.ok);
    const record = state.results[0].record;
    const perCall = 1_000 * PRICES["model-a"].input + 100 * PRICES["model-a"].output;
    assert.deepEqual(
      [record.costMicrousd, record.modelCalls, record.boundary?.calls],
      [Math.ceil((2 * perCall) / 1_000), 2, 2],
    );
    assert.equal(guard.spentMicrousd, Math.ceil((8 * perCall) / 1_000));
  });

  test("writes a run the cap cut short as incomplete, not as a result, and stops there", async () => {
    const { run, read, guard } = metered(20_000, 3);
    const result = await run();
    assert.equal(result.stopped?.reason, "cap_reached");
    const state = read();
    assert.ok(state.ok);
    assert.equal(state.incomplete.length, 1);
    assert.ok(state.spentNano <= 20_000_000 && guard.spentMicrousd <= 20_000);
    const cut = state.results.find((entry) => entry.incomplete);
    assert.equal(cut?.record.stoppedBy, "spend_cap", "so it is not blamed on the model");
  });

  test("stops when a run claims more model spend than the boundary saw, and counts the larger figure", async () => {
    const { run, guard } = metered(1_000_000, 1, 5_000);
    const result = await run();
    assert.deepEqual([result.ran, result.stopped?.reason], [1, "accounting_mismatch"]);
    assert.equal(guard.spentMicrousd, 5_000);
  });
});
