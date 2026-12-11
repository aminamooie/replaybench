// A model call the provider refused, or never answered. An audit's counterexample, kept here as a test:
// the README's paid command, rehearsed with a key that is not one, filed every run as the model's
// failure (`arm_threw`), and a second start made nothing ("12 already done"). An exhausted credit, a
// rate limit or an outage would have counted against the model the same way, for good. A review of the
// fix found one more: an answer that broke off after a 200, on both of the SDK's tries, was filed the
// same way, and the stage went on.
//
// A run ends as made only by its arm. One whose latest model call the provider refused (an error
// status) or never answered (no status at all, or a 200 whose body could not be read as a JSON
// object), like one the cap cut short or one whose call the boundary refused, is on file as
// incomplete: the stage stops there, the run is made again from its start on the next start, and what
// its calls cost stays counted. A call the client tried again, and was answered, is not a failure;
// neither is an answer that does not say what it used, nor an arm that throws on its own.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import {
  anthropicMessages,
  createBoundary,
  finishedRecords,
  frozenRunList,
  headerLine,
  openAIResponses,
  readJournal,
  runStage,
  SpendGuard,
  type Arm,
  type Bench,
  type JournalHeader,
  type JournalState,
  type PriceTable,
  type RunIdentity,
} from "../src/index.js";
import { CLAUDE_ARM_CODE, claudeArm } from "../examples/city-outings/arms/claude.js";
import { BENCH, BENCH_CODE } from "../examples/city-outings/bench.js";
import { CASES, FROZEN } from "../examples/city-outings/cases.js";
import { checkCredentials } from "../examples/city-outings/credentials.js";
import { PRICES as CLAUDE_PRICES } from "../examples/city-outings/prices.js";
import { file } from "./helpers.js";

// --- A stage of three runs, each one call, over a journal kept in memory ---------------------------------------

type World = Record<string, never>;
const tools = { noop: (_world: World, _asked: Record<string, never>) => ({ status: "ok" }) };
type Tools = typeof tools;
type Outcome = { answered: boolean };

const bench: Bench<World, Tools, Outcome> = {
  frozen: { version: "1", digest: "provider" },
  code: "bench-provider",
  cases: [{ id: "c", request: "go", world: "w", expect: [{ check: "answered" }] }],
  worlds: { w: {} },
  tools,
  checks: { answered: (_spec, { outcome }) => ({ pass: outcome.answered, reason: "it answered" }) },
  failedOutcome: () => ({ answered: false }),
};
const HEADER: JournalHeader = { set: bench.frozen, code: { bench: bench.code, arm: null }, config: {} };
const ROWS: RunIdentity[] = [0, 1, 2].map((repeat) => ({ arm: "paid", caseId: "c", wording: 0, repeat }));
const FIRST = "paid|c|0|0";
// $2 and $10 per million tokens: 5,000 tokens each way is USD 0.06 a call.
const PRICES: PriceTable = { "model-a": { input: 2_000, cachedInput: 100, cacheWrite: 2_500, output: 10_000 } };
const CALL_NANO = 60_000_000;
const URL_ = "https://fixture.example.com/v1/responses";

/** What the transport does with one call: answer it, answer it with an error status, throw, or give the
 * response made here. */
type Answer = "answered" | { status: number; body?: unknown } | Error | (() => Response);
const answered = (): Response =>
  Response.json({
    id: "r",
    model: "deploy-a",
    output: [],
    usage: {
      input_tokens: 5_000,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 5_000,
      output_tokens_details: { reasoning_tokens: 0 },
    },
  });
const refusedKey = {
  status: 401,
  body: { error: { message: "Incorrect API key provided", type: "invalid_request_error", code: "invalid_api_key" } },
};

/** How the fixture arm behaves: a client that tries a failed call again `retries` times, then throws,
 * as an SDK does; and an arm that throws on its own after its call. */
interface Behaviour {
  retries?: number;
  throwsAfter?: boolean;
  /** A request the boundary does not let out, sent first. */
  strays?: boolean;
  /** An arm that returns, whatever its call got, and says what it likes about itself. */
  returns?: { errorCode?: string };
}

function paidStage(script: Answer[], behaviour: Behaviour = {}, before: string[] = []) {
  const lines = before.length ? [...before] : [headerLine(HEADER)];
  const state = readJournal(file(...lines), HEADER);
  assert.ok(state.ok);
  const guard = SpendGuard.resumed(1_000_000, state.spentNano, state.stopped);
  let sent = 0;
  const boundary = createBoundary({
    host: "fixture.example.com",
    adapter: openAIResponses,
    models: { "deploy-a": "model-a" },
    prices: PRICES,
    guard,
    write: (line) => {
      lines.push(line);
    },
    outputCeilingTokens: 16_000,
    transport: async () => {
      sent += 1;
      const next = script.length ? script.shift()! : "answered";
      if (next instanceof Error) throw next;
      if (typeof next === "function") return next();
      if (next === "answered") return answered();
      return Response.json(next.body ?? {}, { status: next.status });
    },
  });
  const arm: Arm<World, Tools, Outcome> = {
    name: "paid",
    async run() {
      if (behaviour.strays) await boundary.fetch("https://fixture.example.com/v1/models", { method: "GET" });
      for (let attempt = 0; ; attempt += 1) {
        const response = await boundary.fetch(URL_, {
          method: "POST",
          body: JSON.stringify({ model: "deploy-a", input: [{ role: "user", content: "go" }] }),
        });
        if (response.ok || behaviour.returns) break;
        if (attempt >= (behaviour.retries ?? 0)) throw new Error(`the provider answered ${response.status}`);
      }
      if (behaviour.throwsAfter) throw new TypeError("the arm's own mistake");
      return { outcome: { answered: true }, ...(behaviour.returns ?? {}) };
    },
  };
  return {
    lines,
    sent: () => sent,
    run: () =>
      runStage({
        bench,
        rows: ROWS,
        arms: { paid: arm },
        guard,
        journal: state,
        write: (line) => {
          lines.push(line);
        },
        boundary,
      }),
    read: (): JournalState => {
      const read = readJournal(file(...lines), HEADER);
      assert.ok(read.ok);
      return read;
    },
  };
}

describe("a model call the provider refused", () => {
  test("leaves the run to be made again: the stage stops, and a second start makes every run", async () => {
    const first = paidStage([refusedKey, refusedKey, refusedKey]);
    const stopped = await first.run();
    assert.deepEqual(
      [stopped.ran, stopped.left, stopped.stopped?.reason, stopped.stopped?.at],
      [1, 3, "call_failed", FIRST],
      "one run was tried, and nothing more was started",
    );
    assert.match(stopped.stopped!.detail, /401 invalid_request_error/);
    assert.match(stopped.stopped!.detail, /Incorrect API key provided/);
    assert.match(stopped.stopped!.detail, /made again from its start/);
    assert.equal(first.sent(), 1);
    const cut = first.read();
    assert.deepEqual(
      [[...cut.done], cut.incomplete, cut.spentNano],
      [[], [FIRST], 0],
      "nothing is done; nothing spent",
    );
    const entry = cut.results.find((each) => each.key === FIRST)!;
    assert.equal(entry.incomplete, "call_failed:401");
    assert.deepEqual(
      [entry.record.errorCode, entry.record.stoppedBy],
      ["call_failed:401", "provider"],
      "and it is not filed as the model's failure",
    );
    assert.deepEqual(finishedRecords(cut, "paid"), [], "no result is on file to be counted");

    // Started again once the key is good: every run is made, the one the provider refused among them.
    const second = paidStage([], {}, first.lines);
    const went = await second.run();
    assert.deepEqual([went.alreadyDone, went.ran, went.left, went.stopped], [0, 3, 0, undefined]);
    const done = second.read();
    assert.deepEqual([done.done.size, done.incomplete, done.spentNano], [3, [], 3 * CALL_NANO]);
    const records = finishedRecords(done, "paid");
    assert.deepEqual(
      records.map((record) => [record.verdict, record.errorCode]),
      [
        ["pass", undefined],
        ["pass", undefined],
        ["pass", undefined],
      ],
    );
  });

  test("that the client tried again and was answered is not a failure: the run is a result", async () => {
    const stage = paidStage([{ status: 429, body: { error: { type: "rate_limit_error" } } }], { retries: 1 });
    const result = await stage.run();
    assert.deepEqual([result.ran, result.left, result.stopped], [3, 0, undefined]);
    const state = stage.read();
    assert.deepEqual([state.done.size, state.incomplete], [3, []]);
    const record = state.results.find((each) => each.key === FIRST)!.record;
    assert.deepEqual([record.verdict, record.errorCode, record.modelCalls], ["pass", undefined, 2]);
    assert.equal(state.spentNano, 3 * CALL_NANO, "a refused call is not billed");
  });

  test("twice, with the client's tries spent, is a failed call too", async () => {
    const stage = paidStage([refusedKey, { status: 429 }], { retries: 1 });
    const result = await stage.run();
    assert.deepEqual([result.ran, result.stopped?.reason], [1, "call_failed"]);
    assert.equal(stage.read().results[0].incomplete, "call_failed:429", "named by the latest call's status");
  });
});

describe("a model call nobody answered", () => {
  test("stays counted at what was held for it, and the run is made again", async () => {
    const first = paidStage([new Error("socket hang up")]);
    const stopped = await first.run();
    assert.deepEqual([stopped.ran, stopped.stopped?.reason], [1, "call_failed"]);
    assert.match(stopped.stopped!.detail, /No readable answer came back/);
    assert.match(stopped.stopped!.detail, /socket hang up/);
    const cut = first.read();
    const held = cut.spentNano;
    assert.ok(held > 0, "the call may have been billed, so its hold is counted");
    assert.deepEqual([cut.uncertainNano, cut.incomplete, cut.done.size], [held, [FIRST], 0]);
    assert.equal(cut.results[0].incomplete, "call_failed:no_answer");

    const second = paidStage([], {}, first.lines);
    const went = await second.run();
    assert.deepEqual([went.ran, went.left, went.stopped], [3, 0, undefined]);
    assert.equal(second.read().spentNano, held + 3 * CALL_NANO, "every call ever sent, counted once");
  });

  test("a 200 whose body is not a JSON object is no answer either: the run is made again", async () => {
    for (const [body, type] of [
      ["<html><body>Bad gateway</body></html>", "text/html"],
      ["null", "application/json"],
    ]) {
      const first = paidStage([() => new Response(body, { status: 200, headers: { "content-type": type } })]);
      const stopped = await first.run();
      assert.deepEqual([stopped.ran, stopped.stopped?.reason], [1, "call_failed"], body);
      assert.match(stopped.stopped!.detail, /No readable answer came back/);
      assert.match(stopped.stopped!.detail, /a 200 whose body could not be read/);
      const cut = first.read();
      assert.deepEqual([cut.done.size, cut.incomplete], [0, [FIRST]]);
      assert.equal(cut.results[0].incomplete, "call_failed:no_answer");
      assert.ok(
        cut.spentNano > 0 && cut.uncertainNano === cut.spentNano,
        "it may have been billed: its hold is counted",
      );

      const second = paidStage([], {}, first.lines);
      const went = await second.run();
      assert.deepEqual([went.ran, went.left, went.stopped, second.read().done.size], [3, 0, undefined, 3]);
    }
  });

  test("an answer that does not say what it used is still an answer: the run is a result, at its hold", async () => {
    const stage = paidStage([() => Response.json({ id: "r", model: "deploy-a", output: [] })]);
    const result = await stage.run();
    assert.deepEqual([result.ran, result.left, result.stopped], [3, 0, undefined]);
    const state = stage.read();
    assert.deepEqual([state.done.size, state.incomplete], [3, []]);
    assert.ok(state.uncertainNano > 0, "what it used is not known, so its hold is counted");
    assert.equal(state.spentNano, state.uncertainNano + 2 * CALL_NANO);
  });
});

describe("a run that ends some other way", () => {
  test("an arm that returns after its latest call failed has not made the run: it is incomplete, under its own record", async () => {
    const stage = paidStage([refusedKey], { returns: {} });
    const result = await stage.run();
    assert.deepEqual([result.ran, result.stopped?.reason], [1, "call_failed"]);
    const entry = stage.read().results[0];
    assert.deepEqual(
      [entry.incomplete, entry.record.stoppedBy, entry.record.errorCode],
      ["call_failed:401", "provider", undefined],
    );
  });

  test("an arm that names a refusal the boundary never made is not taken at its word", async () => {
    const stage = paidStage([], { returns: { errorCode: "refused:made_up" } });
    const result = await stage.run();
    assert.deepEqual([result.ran, result.left, result.stopped], [3, 0, undefined]);
    const state = stage.read();
    assert.deepEqual([state.done.size, state.incomplete], [3, []]);
  });

  test("an arm that throws on its own, after its call was answered, is the model's failure, and the stage goes on", async () => {
    const stage = paidStage([], { throwsAfter: true });
    const result = await stage.run();
    assert.deepEqual([result.ran, result.left, result.stopped], [3, 0, undefined]);
    const state = stage.read();
    assert.deepEqual([state.done.size, state.incomplete], [3, []]);
    assert.deepEqual([state.results[0].record.errorCode, state.results[0].record.stoppedBy], ["arm_threw", undefined]);
  });

  test("a call the boundary refused ends the run as incomplete, and the stage stops", async () => {
    // A request that is not a model call (a client renewing its login, say) is refused, and the arm throws.
    const first = paidStage([], { strays: true });
    const stopped = await first.run();
    assert.deepEqual([stopped.ran, stopped.left, stopped.stopped?.reason], [1, 3, "boundary_refused"]);
    assert.match(stopped.stopped!.detail, /not_a_model_call/);
    assert.equal(first.sent(), 0);
    const cut = first.read();
    assert.deepEqual([cut.done.size, cut.incomplete], [0, [FIRST]]);
    assert.equal(cut.results[0].incomplete, "refused:not_a_model_call");
    assert.equal(cut.results[0].record.stoppedBy, "boundary:not_a_model_call");

    const second = paidStage([], {}, first.lines);
    const went = await second.run();
    assert.deepEqual([went.ran, went.left, went.stopped], [3, 0, undefined]);
  });
});

// --- The example's Claude arm, through the Anthropic SDK -----------------------------------------------------

const NAMES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CONFIG_DIR",
  "ANTHROPIC_PROFILE",
] as const;
const MODEL = "claude-opus-5-5";
const CLAUDE_HEADER: JournalHeader = {
  set: FROZEN,
  code: { bench: BENCH_CODE, arm: CLAUDE_ARM_CODE },
  config: { fixture: true },
};
const CLAUDE_ROWS = frozenRunList(CASES).map((row) => ({ arm: `claude:${MODEL}`, ...row, repeat: 0 }));

/** The Messages API's answer: the arm submits an outing at once. */
const submitted = (): Response =>
  Response.json({
    id: "msg",
    type: "message",
    role: "assistant",
    model: MODEL,
    content: [
      {
        type: "tool_use",
        id: "t1",
        name: "submit_answer",
        input: {
          kind: "answer",
          from: "home",
          ends_back_at_start: false,
          mode: "drive",
          stops: [{ ref: "p-lantern", arrival_local: "2026-03-14T18:31", shown_open: true }],
          legs: [{ from: "home", to: "p-lantern", minutes: 1 }],
          unmet: [],
        },
      },
    ],
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 2_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 300 },
  });
const anthropicError = (status: number, type: string, message: string): Response =>
  Response.json(
    { type: "error", error: { type, message } },
    // The SDK waits as long as the provider asks before it tries again: a millisecond here.
    { status, headers: { "retry-after-ms": "1" } },
  );
/** A 200 whose body breaks off partway, as when the connection drops (undici's error is a `TypeError`). */
const brokenOff = (): Response => {
  const whole = new TextEncoder().encode(
    JSON.stringify({ id: "msg", type: "message", role: "assistant", model: MODEL }),
  );
  let begun = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (begun) {
          controller.error(new TypeError("terminated"));
          return;
        }
        begun = true;
        controller.enqueue(whole.subarray(0, 24));
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
};

function claudeStage(answer: (call: number) => Response, before: string[] = []) {
  const lines = before.length ? [...before] : [headerLine(CLAUDE_HEADER)];
  const state = readJournal(file(...lines), CLAUDE_HEADER);
  assert.ok(state.ok);
  const guard = SpendGuard.resumed(5_000_000, state.spentNano, state.stopped);
  let calls = 0;
  const boundary = createBoundary({
    host: "api.anthropic.com",
    adapter: anthropicMessages,
    models: { [MODEL]: MODEL },
    prices: CLAUDE_PRICES,
    guard,
    write: (line) => {
      lines.push(line);
    },
    outputCeilingTokens: 8_192,
    transport: async () => answer(calls++),
  });
  const arm = claudeArm({ fetch: boundary.fetch, model: MODEL, effort: "medium" });
  return {
    lines,
    calls: () => calls,
    run: () =>
      runStage({
        bench: BENCH,
        rows: CLAUDE_ROWS,
        arms: { [arm.name]: arm },
        guard,
        journal: state,
        write: (line) => {
          lines.push(line);
        },
        boundary,
      }),
    read: (): JournalState => {
      const read = readJournal(file(...lines), CLAUDE_HEADER);
      assert.ok(read.ok);
      return read;
    },
  };
}

describe("the example's Claude arm, when the provider refuses or fails a call", () => {
  const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
  let folder = "";
  before(() => {
    // A key that is not one, and no saved login to fall back on: nothing here can reach a real account.
    folder = mkdtempSync(path.join(os.tmpdir(), "replaybench-provider-"));
    for (const name of NAMES) delete process.env[name];
    process.env.ANTHROPIC_CONFIG_DIR = folder;
    process.env.ANTHROPIC_API_KEY = "fixture-not-a-key";
  });
  after(() => {
    for (const name of NAMES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    rmSync(folder, { recursive: true, force: true });
  });

  test("a key the API refuses: nothing is filed as done, and a second start makes all twelve runs", async () => {
    const first = claudeStage(() => anthropicError(401, "authentication_error", "invalid x-api-key"));
    const stopped = await first.run();
    assert.deepEqual([stopped.ran, stopped.left, stopped.stopped?.reason], [1, 12, "call_failed"]);
    assert.match(stopped.stopped!.detail, /401 authentication_error: invalid x-api-key/);
    assert.equal(first.calls(), 1, "a refused key is not tried again, and no other run is started");
    const cut = first.read();
    assert.deepEqual([cut.done.size, cut.incomplete.length, cut.spentNano], [0, 1, 0]);

    const second = claudeStage(submitted, first.lines);
    const went = await second.run();
    assert.deepEqual([went.alreadyDone, went.ran, went.left, went.stopped], [0, 12, 0, undefined]);
    const done = second.read();
    assert.equal(done.done.size, 12);
    assert.equal(finishedRecords(done, `claude:${MODEL}`).length, 12);
  });

  test("an overloaded API the SDK tries again, and is answered: the run is a result", async () => {
    const stage = claudeStage((call) =>
      call === 0 ? anthropicError(529, "overloaded_error", "Overloaded") : submitted(),
    );
    const result = await stage.run();
    assert.deepEqual([result.ran, result.left, result.stopped], [12, 0, undefined]);
    const first = stage.read().results[0].record;
    assert.deepEqual([first.errorCode, first.modelCalls], [undefined, 2]);
  });

  test("an overloaded API the SDK has tried again and given up on: the run is made again later", async () => {
    const stage = claudeStage((call) =>
      call < 2 ? anthropicError(529, "overloaded_error", "Overloaded") : submitted(),
    );
    const result = await stage.run();
    assert.deepEqual([result.ran, result.left, result.stopped?.reason], [1, 12, "call_failed"]);
    assert.match(result.stopped!.detail, /529 overloaded_error/);
    assert.equal(stage.read().results[0].incomplete, "call_failed:529");
  });

  test("an answer that breaks off after a 200, on both of the SDK's tries: nothing is filed as done, and a second start makes all twelve runs", async () => {
    const first = claudeStage((call) => (call < 2 ? brokenOff() : submitted()));
    const stopped = await first.run();
    assert.deepEqual([stopped.ran, stopped.left, stopped.stopped?.reason], [1, 12, "call_failed"]);
    assert.match(stopped.stopped!.detail, /No readable answer came back/);
    assert.match(stopped.stopped!.detail, /terminated/);
    assert.equal(first.calls(), 2, "the SDK tried once more, then gave up; no other run was started");
    const cut = first.read();
    assert.deepEqual([cut.done.size, cut.incomplete.length], [0, 1]);
    assert.equal(cut.results[0].incomplete, "call_failed:no_answer");
    assert.ok(
      cut.spentNano > 0 && cut.uncertainNano === cut.spentNano,
      "both may have been billed: their holds are counted",
    );

    const second = claudeStage(submitted, first.lines);
    const went = await second.run();
    assert.deepEqual([went.alreadyDone, went.ran, went.left, went.stopped], [0, 12, 0, undefined]);
    assert.equal(finishedRecords(second.read(), `claude:${MODEL}`).length, 12);
  });

  test("an answer that breaks off once, and the SDK's second try is answered: the run is a result", async () => {
    const stage = claudeStage((call) => (call === 0 ? brokenOff() : submitted()));
    const result = await stage.run();
    assert.deepEqual([result.ran, result.left, result.stopped], [12, 0, undefined]);
    const first = stage.read().results[0].record;
    assert.deepEqual([first.errorCode, first.modelCalls], [undefined, 2]);
  });

  test("the credentials check says a refused key was refused", async () => {
    const transport = (async () => anthropicError(401, "authentication_error", "invalid x-api-key")) as typeof fetch;
    const checked = await checkCredentials(MODEL, { host: "api.anthropic.com", transport });
    assert.ok(!checked.ok);
    assert.match(checked.reason, /^The Anthropic credentials were refused, so nothing was run: 401/);
  });
});
