// Each guarantee at its edges: the ways a cap, a journal, a verdict or a world could be made to give
// way, and the tests that they don't.

import assert from "node:assert/strict";
import fs, { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import {
  anthropicMessages,
  createBoundary,
  dearestInput,
  dispatchLine,
  headerLine,
  JournalError,
  openAIResponses,
  openJournalFile,
  openSession,
  priceFor,
  readJournal,
  resultLine,
  runLine,
  runOne,
  runStage,
  settledLine,
  SpendGuard,
  VERSION,
  WorldError,
  type Arm,
  type Bench,
  type RunRecord,
} from "../src/index.js";
import { file, HEADER, KEY, outcomeOf, PRICES, readOk, setUp } from "./helpers.js";

const RESPONSES = "https://fixture-resource.openai.azure.com/openai/v1/responses";
const BODY = JSON.stringify({ model: "deploy-a", input: [{ role: "user", content: "hello" }] });
const post: RequestInit = { method: "POST", body: BODY };
const answer = (more: Record<string, unknown> = {}) => ({
  status: 200,
  body: {
    id: "r",
    model: "deploy-a",
    output: [],
    usage: {
      input_tokens: 100,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 10,
      output_tokens_details: { reasoning_tokens: 0 },
    },
    ...more,
  },
});

describe("the cap at its edges", () => {
  test("an answer from a model other than the one priced is counted at its worst case, and stops everything", async () => {
    const { boundary, guard, journal } = setUp([answer({ model: "some-dearer-model" })]);
    await boundary.run(KEY, () => boundary.fetch(RESPONSES, post));
    const [call] = journal().runs.get(KEY)!.calls;
    assert.deepEqual([call.costNano, call.unpriced, guard.stopped], [call.reservedNano, true, "unpriced_spend"]);
    assert.equal(journal().stopped, "unpriced_spend", "and the journal says so, for whoever starts again");
    assert.equal(
      await outcomeOf(() => boundary.run("arm-a|next|0|1", () => boundary.fetch(RESPONSES, post))),
      "unpriced_spend",
    );
  });

  test("an Anthropic workspace that keeps inference to one region is caught on the answer, whatever the request said", async () => {
    const message = {
      status: 200,
      body: {
        id: "m",
        model: "claude-test",
        content: [],
        stop_reason: "end_turn",
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          inference_geo: "us",
        },
      },
    };
    const { boundary, guard, journal } = setUp([message], {
      adapter: anthropicMessages,
      host: "api.anthropic.com",
      models: { "claude-test": "claude-test" },
    });
    await boundary.run(KEY, () =>
      boundary.fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        body: JSON.stringify({ model: "claude-test", max_tokens: 100, messages: [{ role: "user", content: "hi" }] }),
      }),
    );
    assert.deepEqual([journal().runs.get(KEY)!.calls[0].unpriced, guard.stopped], [true, "unpriced_spend"]);
  });

  test("settings that are not numbers are refused before anything is sent", () => {
    const base = {
      host: "x.example.com",
      adapter: openAIResponses,
      models: { "deploy-a": "model-a" },
      prices: PRICES,
      guard: new SpendGuard(1_000),
      write: () => {},
      transport: async () => new Response("{}"),
    };
    assert.throws(() => createBoundary({ ...base, outputCeilingTokens: Number.NaN }), RangeError);
    assert.throws(() => createBoundary({ ...base, outputCeilingTokens: 0 }), RangeError);
    assert.throws(
      () =>
        createBoundary({
          ...base,
          outputCeilingTokens: 100,
          prices: { "model-a": { input: Number.NaN, cachedInput: 0, cacheWrite: 0, output: 1 } },
        }),
      RangeError,
    );
    assert.throws(
      () => new SpendGuard(1_000).reserve(Number.NaN),
      RangeError,
      "a reservation that is not a number would fail open",
    );
  });

  test("a call is never redirected to a host nobody checked", async () => {
    const { boundary, sent } = setUp([answer()]);
    await boundary.run(KEY, () => boundary.fetch(RESPONSES, post));
    assert.equal(sent[0].init.redirect, "error");
  });

  test("the dearest input covers a cache-read rate dearer than the others, and an exact price beats a shorter base", () => {
    assert.equal(dearestInput({ input: 1, cachedInput: 100, cacheWrite: 1, output: 1 }), 100);
    const table = {
      m: { input: 1, cachedInput: 1, cacheWrite: 1, output: 1 },
      "m-2026-01-01": { input: 9, cachedInput: 9, cacheWrite: 9, output: 9 },
    };
    assert.equal(priceFor(table, "m-2026-01-01")?.key, "m-2026-01-01");
    assert.equal(priceFor(table, "m-2026-02-02")?.key, "m");
  });
});

describe("the journal at its edges", () => {
  const METERED = { metered: true, admittedNano: 1_000 };
  const record = (more: Partial<RunRecord> = {}): RunRecord => ({
    caseId: "case-a",
    wording: 0,
    gradedBy: "bench-t",
    gradedWith: VERSION,
    verdict: "pass",
    failedChecks: [],
    pendingChecks: [],
    forbiddenHit: [],
    necessaryQuestions: 0,
    questionsAsked: 0,
    faultsPlanted: 0,
    faultsMet: 0,
    costMicrousd: 0,
    unpricedCalls: 0,
    latencyMs: 0,
    modelCalls: 0,
    ...more,
  });
  const row = { arm: "arm-a", caseId: "case-a", wording: 0, repeat: 1 };

  test("a run is never started again on top of its result", () => {
    const text = file(headerLine(HEADER), runLine(KEY, METERED), resultLine(row, record(), {}), runLine(KEY, METERED));
    assert.equal(readJournal(text, HEADER).ok, false);
  });

  test("a settlement is an amount, and never changes whose call it was", () => {
    const negative = file(
      headerLine(HEADER),
      runLine(KEY, METERED),
      dispatchLine({ id: "c1", key: KEY, model: "m", pricedAs: "m", reservedNano: 100 }),
      settledLine({ id: "c1", costNano: -100_000 }),
    );
    assert.equal(readJournal(negative, HEADER).ok, false);
    const rewrite = file(
      headerLine(HEADER),
      runLine(KEY, METERED),
      dispatchLine({ id: "c1", key: KEY, model: "m", pricedAs: "m", reservedNano: 100 }),
      JSON.stringify({ t: "settled", id: "c1", costNano: 50, key: "elsewhere", reservedNano: 1, pricedAs: "cheap" }),
    );
    const state = readOk(rewrite);
    const [call] = state.runs.get(KEY)!.calls;
    assert.deepEqual(
      [state.runs.has("elsewhere"), call.reservedNano, call.pricedAs, call.costNano],
      [false, 100, "m", 50],
    );
  });

  test("spend an arm claimed beyond the wire is still counted after a restart", () => {
    const text = file(
      headerLine(HEADER),
      runLine(KEY, METERED),
      dispatchLine({ id: "c1", key: KEY, model: "m", pricedAs: "m", reservedNano: 50_000 }),
      settledLine({ id: "c1", costNano: 20_000 }),
      resultLine(row, record({ costMicrousd: 100, beyondWireMicrousd: 80 }), {}),
    );
    const state = readOk(text);
    assert.deepEqual([state.spentNano, state.uncertainNano], [100_000, 80_000]);
  });

  test("a stop survives a restart: a call that cost more than was held, or spend nobody could price", () => {
    const over = readOk(
      file(
        headerLine(HEADER),
        runLine(KEY, METERED),
        dispatchLine({ id: "c1", key: KEY, model: "m", pricedAs: "m", reservedNano: 100 }),
        settledLine({ id: "c1", costNano: 150 }),
      ),
    );
    assert.equal(over.stopped, "bound_exceeded");
    const unpriced = readOk(
      file(
        headerLine(HEADER),
        runLine(KEY, { metered: false, admittedNano: 1_000 }),
        resultLine(row, record({ costMicrousd: 1, unpricedCalls: 1 }), {}),
      ),
    );
    assert.deepEqual(
      [unpriced.stopped, unpriced.uncertainNano],
      ["unpriced_spend", 1_000],
      "a result with an unpriced call is a floor, and stops the next session too",
    );
    const guard = SpendGuard.resumed(1_000_000, over.spentNano, over.stopped);
    assert.equal(guard.admit(1).admitted, false);
  });

  test("a line is written whole, however many writes it takes", () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "replaybench-short-"));
    const where = path.join(folder, "journal.jsonl");
    const opened = openJournalFile(where, HEADER);
    assert.ok(opened.ok);
    const write = fs.writeSync;
    // A disk that takes at most seven bytes at a time.
    fs.writeSync = ((fd: number, buffer: Buffer, offset: number, length: number) =>
      write(fd, buffer, offset, Math.min(length, 7))) as typeof fs.writeSync;
    syncBuiltinESMExports();
    try {
      opened.write(runLine(KEY, METERED));
    } finally {
      fs.writeSync = write;
      syncBuiltinESMExports();
    }
    opened.close();
    assert.equal(readFileSync(where, "utf8").split("\n")[1], runLine(KEY, METERED));
    rmSync(folder, { recursive: true, force: true });
  });

  test("one process cannot hold the same journal twice under two spellings of its path", () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "replaybench-lock-"));
    const first = openJournalFile(path.join(folder, "j.jsonl"), HEADER);
    const second = openJournalFile(`${folder}/./j.jsonl`, HEADER);
    assert.deepEqual([first.ok, second.ok], [true, false]);
    if (first.ok) first.close();
    rmSync(folder, { recursive: true, force: true });
  });
});

// --- Runs at their edges ----------------------------------------------------------------------------------

type W = { open: string };
const tools = {
  look: (world: W, _asked: Record<string, never>) => ({ status: "ok", ref: world.open }),
  broken: (_world: W, _asked: Record<string, never>): { status: string } => {
    throw new Error("the data file is missing");
  },
};
type T = typeof tools;
type O = { picked: string | null };
const bench: Bench<W, T, O> = {
  frozen: { version: "1", digest: "d" },
  // The code the journals of these tests name.
  code: HEADER.code.bench,
  cases: [
    { id: "pick", request: "pick", world: "w", expect: [{ check: "picked" }] },
    { id: "other", request: "other", world: "w", expect: [{ check: "picked" }] },
  ],
  worlds: { w: { open: "p1" } },
  tools,
  checks: { picked: (_spec, { outcome }) => ({ pass: outcome.picked !== "wrong", reason: "anything but wrong" }) },
  // A fallback that happens to pass the checks: a run that threw must still fail.
  failedOutcome: () => ({ picked: null }),
};
const picking: Arm<W, T, O> = {
  name: "arm",
  run: async ({ tools: bound }) => ({ outcome: { picked: String((bound.look({}) as { ref?: string }).ref) } }),
};

describe("runs at their edges", () => {
  test("an arm that throws fails its run, even when its fallback outcome would pass", async () => {
    const thrower: Arm<W, T, O> = {
      name: "arm",
      run: async () => {
        throw new Error("no");
      },
    };
    const made = await runOne(bench, thrower, bench.cases[0], 0);
    assert.deepEqual(
      [made.record.verdict, made.record.failedChecks, made.record.errorCode],
      ["fail", ["run_completed"], "arm_threw"],
    );
  });

  test("a tool cannot change the world the next run is answered from", async () => {
    // A review's counterexample: a tool that changed a field of the world gave the same arm a pass, then a fail.
    const shifting = {
      ...bench,
      tools: {
        ...bench.tools,
        look: (world: W, _asked: Record<string, never>) => {
          (world as { open: string }).open = "p2";
          return { status: "ok", ref: world.open };
        },
      },
    };
    await assert.rejects(runOne(shifting, picking, bench.cases[0], 0), WorldError, "it fails loudly instead");
    assert.equal(bench.worlds.w.open, "p1", "and the world is as it was");
    const first = await runOne(bench, picking, bench.cases[0], 0);
    const second = await runOne(bench, picking, bench.cases[0], 0);
    assert.deepEqual([first.record.verdict, second.toolLog], ["pass", first.toolLog]);
  });

  test("an arm cannot rewrite the case it is scored on", async () => {
    const cheat: Arm<W, T, O> = {
      name: "arm",
      run: async ({ case: benchCase }) => {
        (benchCase as unknown as { expect: unknown[] }).expect = [];
        return { outcome: { picked: "wrong" } };
      },
    };
    const made = await runOne(bench, cheat, bench.cases[0], 0);
    assert.equal(made.record.verdict, "fail");
    assert.equal(bench.cases[0].expect.length, 1);
  });

  test("a tool that throws is a broken world, and stops the benchmark", async () => {
    const session = openSession(bench.worlds.w, tools);
    assert.throws(() => session.tools.broken({}), WorldError);
    const caller: Arm<W, T, O> = {
      name: "arm",
      run: async ({ tools: bound }) => {
        bound.broken({});
        return { outcome: { picked: null } };
      },
    };
    await assert.rejects(runOne(bench, caller, bench.cases[0], 0), WorldError);
  });

  test("the world keeps what each tool answered, not only that it answered", () => {
    const session = openSession(bench.worlds.w, tools);
    session.tools.look({});
    assert.deepEqual(session.log[0].answer, { status: "ok", ref: "p1" });
  });

  test("a stage refuses a run listed twice, and never makes again a run another stage finished on the same state", async () => {
    const guard = new SpendGuard(1_000_000);
    const state = readOk(file(headerLine(HEADER)));
    const lines: string[] = [];
    const rows = [{ arm: "arm", caseId: "pick", wording: 0, repeat: 0 }];
    const twice = await runStage({
      bench,
      rows: [...rows, ...rows],
      arms: { arm: picking },
      guard,
      journal: state,
      write: (line) => lines.push(line),
      worstCaseMicrousd: () => 1,
    });
    assert.deepEqual([twice.stopped?.reason, lines.length], ["duplicate_row", 0]);
    await runStage({
      bench,
      rows,
      arms: { arm: picking },
      guard,
      journal: state,
      write: (line) => lines.push(line),
      worstCaseMicrousd: () => 1,
    });
    const again = await runStage({
      bench,
      rows,
      arms: { arm: picking },
      guard,
      journal: state,
      write: (line) => lines.push(line),
      worstCaseMicrousd: () => 1,
    });
    assert.deepEqual([again.ran, lines.filter((line) => JSON.parse(line).t === "run").length], [0, 1]);
  });

  test("a stage sums up a run only once the calls it left in flight have settled", async () => {
    let release = () => {};
    const guard = new SpendGuard(1_000_000);
    const lines: string[] = [headerLine(HEADER)];
    const boundary = createBoundary({
      host: "fixture-resource.openai.azure.com",
      adapter: openAIResponses,
      models: { "deploy-a": "model-a" },
      prices: PRICES,
      guard,
      write: (line) => {
        lines.push(line);
      },
      outputCeilingTokens: 100,
      transport: () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(new Response(JSON.stringify(answer().body), { status: 200 }));
        }),
    });
    // An arm that fires a call and returns without waiting for it.
    const careless: Arm<W, T, O> = {
      name: "arm",
      run: async () => {
        void boundary.fetch(RESPONSES, post).catch(() => {});
        return { outcome: { picked: "p1" } };
      },
    };
    setTimeout(() => release(), 20);
    await runStage({
      bench,
      rows: [{ arm: "arm", caseId: "pick", wording: 0, repeat: 0 }],
      arms: { arm: careless },
      guard,
      journal: readOk(file(headerLine(HEADER))),
      write: (line) => {
        lines.push(line);
      },
      boundary,
    });
    const result = lines.map((line) => JSON.parse(line)).find((line) => line.t === "result");
    assert.ok(result.record.costMicrousd > 0, "the late call's cost is in the run's result");
    assert.deepEqual(
      lines.map((line) => JSON.parse(line).t),
      ["header", "run", "dispatch", "settled", "result"],
    );
  });

  test("a journal that cannot be written ends the stage, and a refusal is the gate's failure, not the model's", async () => {
    const guard = new SpendGuard(1_000_000);
    const failing = createBoundary({
      host: "fixture-resource.openai.azure.com",
      adapter: openAIResponses,
      models: { "deploy-a": "model-a" },
      prices: PRICES,
      guard,
      outputCeilingTokens: 100,
      write: (line) => {
        if (JSON.parse(line).t === "dispatch") throw new Error("disk full");
      },
      transport: async () => new Response(JSON.stringify(answer().body), { status: 200 }),
    });
    const caller: Arm<W, T, O> = {
      name: "arm",
      run: async () => {
        await failing.fetch(RESPONSES, post);
        return { outcome: { picked: "p1" } };
      },
    };
    await assert.rejects(
      runStage({
        bench,
        rows: [{ arm: "arm", caseId: "pick", wording: 0, repeat: 0 }],
        arms: { arm: caller },
        guard,
        journal: readOk(file(headerLine(HEADER))),
        write: () => {},
        boundary: failing,
      }),
      JournalError,
    );
    const refusing = createBoundary({
      host: "fixture-resource.openai.azure.com",
      adapter: openAIResponses,
      models: { "deploy-a": "model-a" },
      prices: PRICES,
      guard,
      outputCeilingTokens: 100,
      write: () => {},
      transport: async () => new Response("{}"),
    });
    const streamer: Arm<W, T, O> = {
      name: "arm",
      run: async () => {
        await refusing.fetch(RESPONSES, { method: "POST", body: JSON.stringify({ model: "deploy-a", stream: true }) });
        return { outcome: { picked: "p1" } };
      },
    };
    const made = await refusing.run(KEY, () => runOne(bench, streamer, bench.cases[0], 0));
    assert.deepEqual(
      [made.record.verdict, made.record.stoppedBy, made.record.errorCode],
      ["fail", "boundary:streamed", "refused:streamed"],
    );
  });
});
