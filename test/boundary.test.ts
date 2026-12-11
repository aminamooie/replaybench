// The boundary a paid run cannot get around. Every request goes through one function, which refuses
// everything by default and lets out only a model call to the one named host, after the most it can
// cost is held against the cap and written to the journal.
//
// An audit's counterexamples, kept here as tests: a run admitted on an assumed cost settled at twice
// the cap; and a reading that retried made two model calls on one admission. Both come from admitting
// a whole run on a guess. Here the limit sits where a call is sent, so a retry is one more call that
// has to fit, like any other.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { againLine, anthropicMessages, INPUT_MARGIN_TOKENS, readJournal } from "../src/index.js";
import { CEILING, KEY, outcomeOf, PRICES, setUp } from "./helpers.js";

const HOST = "fixture-resource.openai.azure.com";
const URL_OK = `https://${HOST}/openai/v1/responses?api-version=preview`;
const A = PRICES["model-a"];
const BODY = { model: "deploy-a", input: [{ role: "user", content: "hello" }], reasoning: { effort: "high" } };

/** What a Responses call answers with: text, and how many tokens it used. */
const answer = (usage = { input: 120, cached: 0, output: 30, reasoning: 10 }, more: Record<string, unknown> = {}) => ({
  status: 200,
  body: {
    id: "resp_1",
    created_at: 1,
    model: "deploy-a",
    output: [
      {
        type: "message",
        role: "assistant",
        id: "msg_1",
        content: [{ type: "output_text", text: '{"ok":true}', annotations: [] }],
      },
    ],
    usage: {
      input_tokens: usage.input,
      input_tokens_details: { cached_tokens: usage.cached },
      output_tokens: usage.output,
      output_tokens_details: { reasoning_tokens: usage.reasoning },
    },
    ...more,
  },
});

const post = (
  body: object,
  more: { url?: string; method?: string; signal?: AbortSignal } = {},
): [string, RequestInit] => [
  more.url ?? URL_OK,
  {
    method: more.method ?? "POST",
    headers: { "content-type": "application/json", "api-key": "fixture-not-a-key" },
    body: JSON.stringify(body),
    ...(more.signal ? { signal: more.signal } : {}),
  },
];

const costOf = (usage: { input: number; cached: number; output: number }) =>
  (usage.input - usage.cached) * A.input + usage.cached * A.cachedInput + usage.output * A.output;

describe("a model call", () => {
  test("is held, written, sent and settled, in that order", async () => {
    const usage = { input: 9_000, cached: 4_000, output: 1_300, reasoning: 900 };
    const { boundary, guard, happened, sent, journal } = setUp([answer(usage)]);
    const response = await boundary.run(KEY, () => boundary.fetch(...post(BODY)));
    assert.deepEqual(
      happened,
      ["written run", "written dispatch", "sent", "written settled"],
      "the run is on the journal before it starts, the call before it is sent, and what it cost when it returns",
    );
    const body = (await response.json()) as { output: Array<{ content: Array<{ text: string }> }> };
    assert.equal(body.output[0].content[0].text, '{"ok":true}', "the caller gets the answer whole");
    const read = journal();
    const [call] = read.runs.get(KEY)!.calls;
    assert.deepEqual(
      [call.costNano, read.spentNano, guard.outstandingMicrousd],
      [costOf(usage), costOf(usage), 0],
      "what it cost is worked out from the tokens it used, and nothing stays held",
    );
    assert.deepEqual(
      [
        call.model,
        call.pricedAs,
        call.reportedModel,
        call.effort,
        call.inputTokens,
        call.cachedInputTokens,
        call.outputTokens,
        call.reasoningTokens,
        call.status,
      ],
      ["deploy-a", "model-a", "deploy-a", "high", 9_000, 4_000, 1_300, 900, 200],
      "the journal keeps the evidence of the call",
    );
    const bytes = Buffer.byteLength(String(sent[0].init.body));
    assert.equal(
      call.reservedNano,
      (bytes + INPUT_MARGIN_TOKENS) * Math.max(A.input, A.cacheWrite) + CEILING * A.output,
      "what was held is every byte as a token at the dearest input price, plus the whole output ceiling",
    );
    assert.ok(call.reservedNano > (call.costNano ?? 0), "which is more than it did cost");
    assert.deepEqual(boundary.tally(KEY), {
      calls: 1,
      costNano: costOf(usage),
      uncertainNano: 0,
      refusedForCap: 0,
      refused: {},
      truncated: 0,
      unpriced: 0,
      inFlight: 0,
      unanswered: null,
    });
  });

  test("is sent with the run's output ceiling unless it names a lower one", async () => {
    const { boundary, sent } = setUp([answer(), answer(), answer()]);
    await boundary.run(KEY, async () => {
      await boundary.fetch(...post(BODY));
      await boundary.fetch(...post({ ...BODY, max_output_tokens: 500 }));
      await boundary.fetch(...post({ ...BODY, max_output_tokens: 90_000 }));
    });
    assert.deepEqual(
      sent.map((each) => each.body.max_output_tokens),
      [CEILING, 500, CEILING],
    );
    assert.deepEqual(sent[0].body.input, BODY.input, "nothing else about the request is touched");
  });

  test("an exchange of words, reasoning and the caller's own tool calls is sent, whatever words are in it", async () => {
    const ORDINARY = [
      { role: "developer", content: "Be brief." },
      { role: "user", content: [{ type: "input_text", text: "hello" }] },
      {
        type: "reasoning",
        id: "rs_1",
        encrypted_content: "gAAAA",
        summary: [{ type: "summary_text", text: "Thinking." }],
      },
      {
        type: "function_call",
        call_id: "c1",
        name: "lookUp",
        arguments: '{"file_id":"a word in what a tool was asked"}',
      },
      { type: "function_call_output", call_id: "c1", output: '{"image_url":"a word in what a tool said"}' },
      { type: "function_call_output", call_id: "c2", output: [{ type: "input_text", text: "found" }] },
      { role: "assistant", content: [{ type: "output_text", text: "Done." }] },
    ];
    const { boundary, sent } = setUp([answer()]);
    await boundary.run(KEY, () =>
      boundary.fetch(
        ...post({
          ...BODY,
          input: ORDINARY,
          tools: [{ type: "function", name: "lookUp", parameters: {} }],
          service_tier: "auto",
          previous_response_id: null,
          store: false,
        }),
      ),
    );
    assert.deepEqual([sent.length, boundary.tally(KEY).refused], [1, {}]);
  });

  test("that uses everything it could still costs no more than was held for it; one the ceiling cut short is counted", async () => {
    const greedy = setUp([
      (init) =>
        new Response(
          JSON.stringify(
            answer({ input: Buffer.byteLength(String(init.body)), cached: 0, output: CEILING, reasoning: CEILING })
              .body,
          ),
          { status: 200 },
        ),
    ]);
    await greedy.boundary.run(KEY, () => greedy.boundary.fetch(...post(BODY)));
    const [call] = greedy.journal().runs.get(KEY)!.calls;
    assert.ok((call.costNano ?? Infinity) <= call.reservedNano && greedy.guard.stopped === null);
    const cut = setUp([answer(undefined, { incomplete_details: { reason: "max_output_tokens" } })]);
    await cut.boundary.run(KEY, () => cut.boundary.fetch(...post(BODY)));
    assert.deepEqual([cut.boundary.tally(KEY).truncated, cut.journal().runs.get(KEY)!.calls[0].truncated], [1, true]);
  });
});

describe("everything else", () => {
  test("is refused before it is sent, counted by reason and by host", async () => {
    const { boundary, sent, happened } = setUp([]);
    const inRun = (input: string, init?: RequestInit) =>
      outcomeOf(() => boundary.run(KEY, () => boundary.fetch(input, init)));
    assert.equal(
      await inRun("https://places.example.com/v1/search", { method: "POST", body: "{}" }),
      "host_not_allowed",
      "any other host",
    );
    assert.equal(
      await inRun("https://weather.example.com/v1/forecast?latitude=1"),
      "host_not_allowed",
      "whatever it is for",
    );
    assert.equal(
      await inRun(...post(BODY, { url: URL_OK.replace("https:", "http:") })),
      "host_not_allowed",
      "the named host over a connection that is not secure is not the named host",
    );
    assert.equal(await inRun(...post(BODY, { url: `https://${HOST}/openai/v1/embeddings` })), "not_a_model_call");
    assert.equal(await inRun(...post(BODY, { method: "GET" })), "not_a_model_call");
    assert.equal(
      await inRun(...post({ ...BODY, stream: true })),
      "streamed",
      "a streamed call reports its tokens too late to be held to a cap",
    );
    assert.equal(await inRun(...post({ ...BODY, model: "some-other-deployment" })), "unknown_model");
    assert.equal(await inRun(URL_OK, { method: "POST", body: "not json" }), "unreadable_request");
    assert.equal(
      await inRun(
        ...post({ ...BODY, tools: [{ type: "function", name: "lookUp", parameters: {} }, { type: "web_search" }] }),
      ),
      "unpriced_tool",
    );
    const UNSEEN: Array<[string, object]> = [
      ["an earlier answer the provider kept", { previous_response_id: "resp_1" }],
      ["a conversation the provider kept", { conversation: "conv_1" }],
      ["a stored prompt", { prompt: { id: "pmpt_1" } }],
      ["an item named only by its id", { input: [...BODY.input, { type: "item_reference", id: "rs_1" }] }],
      [
        "a picture",
        {
          input: [
            {
              role: "user",
              content: [
                { type: "input_text", text: "hello" },
                { type: "input_image", image_url: "data:image/png;base64,AAAA" },
              ],
            },
          ],
        },
      ],
      [
        "a file the provider holds",
        { input: [{ role: "user", content: [{ type: "input_file", file_id: "file_1" }] }] },
      ],
      [
        "a picture handed back by a tool",
        {
          input: [
            ...BODY.input,
            {
              type: "function_call_output",
              call_id: "c1",
              output: [{ type: "input_image", image_url: "https://example.com/a.png" }],
            },
          ],
        },
      ],
    ];
    for (const [what, more] of UNSEEN)
      assert.equal(
        await inRun(...post({ ...BODY, ...more })),
        "unseen_input",
        `a call that brings in ${what} cannot be priced from its bytes`,
      );
    assert.equal(await inRun(...post({ ...BODY, service_tier: "priority" })), "unpriced_tier");
    assert.equal(
      await outcomeOf(() => boundary.fetch(...post(BODY))),
      "no_run_open",
      "a call made outside any run has nothing to be charged to",
    );
    assert.deepEqual(
      [sent.length, happened.filter((each) => each !== "written run")],
      [0, []],
      "none of them was sent, and none was written as sent",
    );
    assert.deepEqual(boundary.tally(KEY).refused, {
      "host_not_allowed:places.example.com": 1,
      "host_not_allowed:weather.example.com": 1,
      [`host_not_allowed:${HOST}`]: 1,
      not_a_model_call: 2,
      streamed: 1,
      unknown_model: 1,
      unreadable_request: 1,
      unpriced_tool: 1,
      unseen_input: 7,
      unpriced_tier: 1,
    });
    assert.deepEqual(boundary.outside(), { no_run_open: 1 });
  });

  test("a model with no price on record is refused", async () => {
    const { boundary } = setUp([], { models: { "deploy-a": "model-nobody-priced" } });
    assert.equal(await outcomeOf(() => boundary.run(KEY, () => boundary.fetch(...post(BODY)))), "unpriced_model");
  });
});

describe("the cap", () => {
  test("is a limit: a call that could pass it is not sent", async () => {
    // Each call here costs about USD 0.031; the most one could cost is about USD 0.045. The cap is USD 0.10.
    const usage = { input: 9_000, cached: 0, output: 1_300, reasoning: 0 };
    const { boundary, guard, sent, journal } = setUp(
      Array.from({ length: 10 }, () => answer(usage)),
      { capMicrousd: 100_000 },
    );
    const outcomes: string[] = [];
    await boundary.run(KEY, async () => {
      for (let call = 0; call < 10; call += 1) outcomes.push(await outcomeOf(() => boundary.fetch(...post(BODY))));
    });
    const made = outcomes.filter((outcome) => outcome === "sent").length;
    assert.ok(
      made >= 1 && made < 10 && outcomes.slice(made).every((outcome) => outcome === "cap_reached"),
      "calls are sent while the most one can cost still fits, and refused from the first that does not",
    );
    assert.deepEqual(
      [sent.length, journal().runs.get(KEY)!.calls.length, boundary.tally(KEY).refusedForCap],
      [made, made, 10 - made],
    );
    assert.ok(guard.spentMicrousd <= 100_000 && journal().spentNano <= 100_000_000, "what was spent is inside the cap");
  });

  test("a retry is one more call, held and written on its own", async () => {
    const usage = { input: 9_000, cached: 0, output: 1_300, reasoning: 0 };
    const flaky = setUp([{ status: 500, body: {} }, answer(usage)]);
    await flaky.boundary.run(KEY, async () => {
      await flaky.boundary.fetch(...post(BODY));
      await flaky.boundary.fetch(...post(BODY));
    });
    assert.equal(flaky.journal().runs.get(KEY)!.calls.length, 2);
  });

  test("a call that fits only once a call in flight returns waits for it", async () => {
    let release = () => {};
    const usage = { input: 100, cached: 0, output: 10, reasoning: 0 };
    // The cap holds one call's worst case at a time, not two.
    const held = setUp(
      [
        () =>
          new Promise<Response>((resolve) => {
            release = () => resolve(new Response(JSON.stringify(answer(usage).body), { status: 200 }));
          }),
        answer(usage),
      ],
      { capMicrousd: 60_000 },
    );
    const first = held.boundary.run(KEY, () => held.boundary.fetch(...post(BODY)));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = held.boundary.run("arm-a|case-b|0|1", () => held.boundary.fetch(...post(BODY)));
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(held.sent.length, 1, "the second waits while the first holds the room");
    release();
    await first;
    await second;
    assert.equal(held.sent.length, 2, "and is sent once the first has settled");
  });
});

describe("a call nobody can price", () => {
  test("is counted at what was held for it, and marked", async () => {
    const down = setUp([new TypeError("fetch failed")]);
    assert.equal(
      await outcomeOf(() => down.boundary.run(KEY, () => down.boundary.fetch(...post(BODY)))),
      "threw TypeError",
      "a call that fails on the way is the caller's to handle",
    );
    const [lost] = down.journal().runs.get(KEY)!.calls;
    assert.deepEqual(
      [lost.costNano, typeof lost.uncertain, down.boundary.tally(KEY).uncertainNano],
      [lost.reservedNano, "string", lost.reservedNano],
    );
    const statuses = async (status: number) => {
      const each = setUp([{ status, body: { error: { message: "no" } } }]);
      await each.boundary.run(KEY, () => each.boundary.fetch(...post(BODY)));
      const [call] = each.journal().runs.get(KEY)!.calls;
      return [call.costNano === 0, call.uncertain === undefined, call.status];
    };
    assert.deepEqual(
      [await statuses(429), await statuses(400), await statuses(401)],
      [
        [true, true, 429],
        [true, true, 400],
        [true, true, 401],
      ],
      "a request the provider turned away before running it cost nothing",
    );
    const broke = setUp([{ status: 503, body: {} }]);
    await broke.boundary.run(KEY, () => broke.boundary.fetch(...post(BODY)));
    const [failed] = broke.journal().runs.get(KEY)!.calls;
    assert.deepEqual(
      [failed.costNano, typeof failed.uncertain, failed.status],
      [failed.reservedNano, "string", 503],
      "one that failed on the provider's side may have run",
    );
    const mute = setUp([{ status: 200, body: { id: "resp", output: [] } }]);
    await mute.boundary.run(KEY, () => mute.boundary.fetch(...post(BODY)));
    assert.equal(
      typeof mute.journal().runs.get(KEY)!.calls[0].uncertain,
      "string",
      "and so is an answer that does not say what it used",
    );
  });
});

describe("cancelling, and a journal that cannot be written", () => {
  test("a call cancelled while it waits for room ends as cancelled, never sent or written", async () => {
    let release = () => {};
    const held = setUp(
      [
        () =>
          new Promise<Response>((resolve) => {
            release = () => resolve(new Response(JSON.stringify(answer().body), { status: 200 }));
          }),
      ],
      { capMicrousd: 60_000 },
    );
    const first = held.boundary.run(KEY, () => held.boundary.fetch(...post(BODY)));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const gone = new AbortController();
    const second = outcomeOf(() =>
      held.boundary.run("arm-a|case-b|0|1", () => held.boundary.fetch(...post(BODY, { signal: gone.signal }))),
    );
    gone.abort();
    assert.equal(await second, "threw AbortError");
    release();
    await first;
    assert.deepEqual([held.sent.length, held.journal().runs.get(KEY)!.calls.length], [1, 1]);
  });

  test("a call the journal could not record is not sent, and holds nothing", async () => {
    const full = setUp([answer()], { writeFails: (line) => JSON.parse(line).t === "dispatch" });
    assert.equal(
      await outcomeOf(() => full.boundary.run(KEY, () => full.boundary.fetch(...post(BODY)))),
      "threw JournalError",
      "a journal that cannot be written is its own kind of failure, which ends the stage",
    );
    assert.deepEqual([full.sent.length, full.guard.outstandingMicrousd], [0, 0]);
  });
});

describe("whose call it is", () => {
  test("two runs at once each get their own calls, and a call made by work a run left behind is still that run's", async () => {
    const { boundary, journal } = setUp([answer(), answer(), answer()]);
    const other = "arm-a|case-b|0|1";
    await Promise.all([
      boundary.run(KEY, () => boundary.fetch(...post(BODY))),
      boundary.run(other, async () => {
        await boundary.fetch(...post(BODY));
      }),
    ]);
    assert.deepEqual([journal().runs.get(KEY)!.calls.length, journal().runs.get(other)!.calls.length], [1, 1]);
    const lingering = "arm-a|case-c|0|1";
    let late: Promise<unknown> = Promise.resolve();
    await boundary.run(lingering, async () => {
      late = new Promise((resolve) => setTimeout(() => resolve(boundary.fetch(...post(BODY))), 10));
    });
    await boundary.quiet(lingering);
    assert.equal(journal().runs.get(lingering)?.calls.length ?? 0, 0, "nothing was in flight when the run returned");
    await late;
    assert.equal(
      journal().runs.get(lingering)!.calls.length,
      1,
      "a call made later by work the run left behind is still that run's",
    );
  });

  test("quiet waits for a run's calls in flight to settle", async () => {
    let release = () => {};
    const slow = setUp([
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(new Response(JSON.stringify(answer().body), { status: 200 }));
        }),
    ]);
    const sent = slow.boundary.run(KEY, async () => {
      void slow.boundary.fetch(...post(BODY));
    });
    await sent;
    await new Promise((resolve) => setTimeout(resolve, 5));
    let settled = false;
    const waiting = slow.boundary.quiet(KEY).then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(
      [settled, slow.boundary.tally(KEY).inFlight],
      [false, 1],
      "the run returned with its call still out",
    );
    release();
    await waiting;
    assert.deepEqual([settled, slow.boundary.tally(KEY).inFlight, slow.boundary.tally(KEY).calls], [true, 0, 1]);
  });

  test("two sessions' calls for the same run sit on one journal without being confused", async () => {
    const first = setUp([answer()]);
    await first.boundary.run(KEY, () => first.boundary.fetch(...post(BODY)));
    const later = setUp([answer()]);
    await later.boundary.run(KEY, () => later.boundary.fetch(...post(BODY)));
    // The first session left the run without a result: the second makes it again only by decision.
    const both = readJournal(
      [...first.lines, againLine(KEY), ...later.lines.slice(1)].map((line) => `${line}\n`).join(""),
    );
    assert.ok(both.ok);
    assert.equal(both.runs.get(KEY)!.calls.length, 2);
    const undecided = readJournal([...first.lines, ...later.lines.slice(1)].map((line) => `${line}\n`).join(""));
    assert.equal(
      undecided.ok,
      false,
      "without the decision, a second start of the same run is a file that cannot be trusted",
    );
  });
});

describe("a dearer rate for long prompts", () => {
  test("is held for every call, and charged only when the input reaches it", async () => {
    const prices = {
      "model-a": {
        ...A,
        above: { inputTokens: 5_000, input: 4_000, cachedInput: 200, cacheWrite: 5_000, output: 20_000 },
      },
    };
    const small = { input: 4_000, cached: 0, output: 100, reasoning: 0 };
    const large = { input: 6_000, cached: 0, output: 100, reasoning: 0 };
    const { boundary, sent, journal } = setUp([answer(small), answer(large)], { prices });
    await boundary.run(KEY, async () => {
      await boundary.fetch(...post(BODY));
      await boundary.fetch(...post(BODY));
    });
    const [first, second] = journal().runs.get(KEY)!.calls;
    assert.equal(
      first.reservedNano,
      (Buffer.byteLength(String(sent[0].init.body)) + INPUT_MARGIN_TOKENS) * 5_000 + CEILING * 20_000,
      "held at the dearer rate",
    );
    assert.equal(
      first.costNano,
      4_000 * A.input + 100 * A.output,
      "a call under the size is charged the ordinary rate",
    );
    assert.equal(second.costNano, 6_000 * 4_000 + 100 * 20_000, "a call over it, the dearer rate for the whole call");
  });
});

describe("the Messages API", () => {
  const MESSAGES_URL = "https://api.anthropic.com/v1/messages";
  const anthropic = { adapter: anthropicMessages, host: "api.anthropic.com", models: { "claude-test": "claude-test" } };
  const message = (usage = { input: 100, write: 0, read: 0, output: 20 }, more: Record<string, unknown> = {}) => ({
    status: 200,
    body: {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-test",
      content: [{ type: "text", text: "hello" }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: {
        input_tokens: usage.input,
        cache_creation_input_tokens: usage.write,
        cache_read_input_tokens: usage.read,
        output_tokens: usage.output,
      },
      ...more,
    },
  });
  const BASE = { model: "claude-test", max_tokens: 1_000, messages: [{ role: "user", content: "hello" }] };
  const send = (body: object): [string, RequestInit] => [
    MESSAGES_URL,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  ];

  test("prices cached and uncached input apart, and counts the whole input", async () => {
    const C = PRICES["claude-test"];
    const { boundary, journal } = setUp([message({ input: 300, write: 1_000, read: 2_000, output: 50 })], anthropic);
    await boundary.run(KEY, () => boundary.fetch(...send(BASE)));
    const [call] = journal().runs.get(KEY)!.calls;
    assert.equal(call.costNano, 300 * C.input + 1_000 * C.cacheWrite + 2_000 * C.cachedInput + 50 * C.output);
    assert.deepEqual([call.inputTokens, call.cachedInputTokens, call.cacheWriteTokens], [3_300, 2_000, 1_000]);
  });

  test("lets out words, the model's thinking handed back, and the caller's own tools", async () => {
    const exchange = {
      ...BASE,
      system: [{ type: "text", text: "Be brief.", cache_control: { type: "ephemeral" } }],
      tools: [
        { name: "look_up", description: "x", input_schema: { type: "object", properties: {} } },
        { type: "custom", name: "other", input_schema: { type: "object" } },
      ],
      messages: [
        { role: "user", content: "hello" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "", signature: "sig" },
            { type: "tool_use", id: "t1", name: "look_up", input: { image: "a word" } },
          ],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "found" }] }],
        },
      ],
      service_tier: "auto",
      cache_control: { type: "ephemeral", ttl: "5m" },
    };
    const { boundary, sent } = setUp([message()], anthropic);
    await boundary.run(KEY, () => boundary.fetch(...send(exchange)));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.max_tokens, 1_000, "a lower ceiling than the run's is left alone");
  });

  test("refuses what its bytes do not bound", async () => {
    const { boundary, sent } = setUp([], anthropic);
    const why = (body: object) =>
      outcomeOf(() => boundary.run(KEY, () => boundary.fetch(...send({ ...BASE, ...body }))));
    assert.equal(await why({ tools: [{ type: "web_search_20260209", name: "web_search" }] }), "unpriced_tool");
    assert.equal(await why({ tools: [{ type: "bash_20250124", name: "bash" }] }), "unpriced_tool");
    assert.equal(
      await why({ mcp_servers: [{ type: "url", url: "https://mcp.example.com", name: "x" }] }),
      "unpriced_tool",
    );
    assert.equal(await why({ context_management: { edits: [{ type: "compact_20260112" }] } }), "unpriced_tool");
    assert.equal(await why({ container: "container_1" }), "unseen_input");
    assert.equal(await why({ thread: { id: "thread_1" } }), "unseen_input");
    assert.equal(await why({ fallbacks: "default" }), "unpriced_tier");
    assert.equal(await why({ speed: "fast" }), "unpriced_tier");
    assert.equal(await why({ service_tier: "priority" }), "unpriced_tier");
    assert.equal(await why({ inference_geo: "us" }), "unpriced_tier");
    assert.equal(
      await why({ system: [{ type: "text", text: "x", cache_control: { type: "ephemeral", ttl: "1h" } }] }),
      "unpriced_tier",
    );
    assert.equal(
      await why({
        messages: [
          { role: "user", content: [{ type: "image", source: { type: "url", url: "https://example.com/a.png" } }] },
        ],
      }),
      "unseen_input",
    );
    assert.equal(
      await why({
        messages: [{ role: "user", content: [{ type: "document", source: { type: "file", file_id: "f1" } }] }],
      }),
      "unseen_input",
    );
    assert.equal(
      await why({
        messages: [
          {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "t1",
                content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }],
              },
            ],
          },
        ],
      }),
      "unseen_input",
    );
    assert.equal(
      await outcomeOf(() =>
        boundary.run(KEY, () =>
          boundary.fetch(`${MESSAGES_URL}/count_tokens`, { method: "POST", body: JSON.stringify(BASE) }),
        ),
      ),
      "not_a_model_call",
    );
    assert.equal(sent.length, 0);
  });

  test("books an overloaded provider at nothing, a cut-short answer as truncated, and a one-hour cache write at what was held", async () => {
    const { boundary, journal } = setUp(
      [
        { status: 529, body: { type: "error" } },
        message(undefined, { stop_reason: "max_tokens" }),
        message(undefined, {
          usage: {
            input_tokens: 10,
            output_tokens: 5,
            cache_creation_input_tokens: 100,
            cache_read_input_tokens: 0,
            cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 100 },
          },
        }),
      ],
      anthropic,
    );
    await boundary.run(KEY, async () => {
      for (let call = 0; call < 3; call += 1) await boundary.fetch(...send(BASE));
    });
    const [overloaded, cut, longWrite] = journal().runs.get(KEY)!.calls;
    assert.deepEqual([overloaded.costNano, overloaded.status], [0, 529]);
    assert.equal(cut.truncated, true);
    assert.deepEqual([longWrite.costNano, typeof longWrite.uncertain], [longWrite.reservedNano, "string"]);
  });

  test("end to end: the Anthropic SDK's own requests, through the boundary", async () => {
    const C = PRICES["claude-test"];
    const { boundary, sent, journal } = setUp(
      [
        message({ input: 120, write: 0, read: 0, output: 30 }),
        { status: 500, body: { type: "error", error: { type: "api_error", message: "busy" } } },
        message({ input: 120, write: 0, read: 0, output: 30 }),
      ],
      anthropic,
    );
    const client = new Anthropic({ apiKey: "fixture-not-a-key", fetch: boundary.fetch, maxRetries: 1 });
    const reply = await boundary.run(KEY, () =>
      client.messages.create({
        model: "claude-test",
        max_tokens: 10_000,
        messages: [{ role: "user", content: "hello" }],
      }),
    );
    assert.equal(
      reply.content[0].type === "text" ? reply.content[0].text : "",
      "hello",
      "the SDK sends its call through the boundary and reads the answer",
    );
    assert.deepEqual(
      [new URL(sent[0].url).host, new URL(sent[0].url).pathname, sent[0].body.max_tokens],
      ["api.anthropic.com", "/v1/messages", CEILING],
      "as the one kind of request the boundary lets out, at the run's ceiling",
    );
    assert.equal(
      journal().runs.get(KEY)!.costNano,
      120 * C.input + 30 * C.output,
      "what the boundary counted from the wire is what the tokens cost",
    );
    const retried = "arm-a|retry|0|1";
    await boundary.run(retried, () =>
      client.messages.create({ model: "claude-test", max_tokens: 100, messages: [{ role: "user", content: "hello" }] }),
    );
    const calls = journal().runs.get(retried)!.calls;
    assert.deepEqual(
      calls.map((call) => call.status),
      [500, 200],
      "a retry the SDK makes by itself passes the boundary as a call of its own",
    );
    assert.ok(
      typeof calls[0].uncertain === "string" && calls[0].costNano === calls[0].reservedNano,
      "and the failed attempt is counted at the most it could have cost",
    );
  });
});
