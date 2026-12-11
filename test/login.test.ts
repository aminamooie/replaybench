// A saved login that has expired, met during a paid run. The SDK renews a login through the client's
// own fetch, which in a paid run is the boundary, and the boundary lets only model calls out.
// - Met during a run, the renewal must not leave. The run is the boundary's stop: an SDK reports the
//   refusal as a connection error of its own, and that is not the model's failure. A paid stage files
//   such a run as incomplete and stops, and makes it again next time (`provider.test.ts`).
// - So the example checks the credentials first (`credentials.ts`). That renews the login on the run's
//   own host and nowhere else, and the run then needs no renewal.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { anthropicMessages, BoundaryRefusal, createBoundary, runOne, SpendGuard } from "../src/index.js";
import { claudeArm } from "../examples/city-outings/arms/claude.js";
import { BENCH } from "../examples/city-outings/bench.js";
import { CASES } from "../examples/city-outings/cases.js";
import { checkCredentials } from "../examples/city-outings/credentials.js";
import { PRICES } from "../examples/city-outings/prices.js";

const NAMES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CONFIG_DIR",
  "ANTHROPIC_PROFILE",
] as const;
const HOST = "api.anthropic.com";
const MODEL = "claude-opus-5-5";
const KEY = `claude:${MODEL}|coffee-now|0|0`;

/** A boundary over a scripted transport, and what reached the transport. */
function scripted(answer: (url: string) => Response) {
  const sent: Array<{ url: string; init: RequestInit }> = [];
  const guard = new SpendGuard(1_000_000);
  const boundary = createBoundary({
    host: HOST,
    adapter: anthropicMessages,
    models: { [MODEL]: MODEL },
    prices: PRICES,
    guard,
    write: () => {},
    outputCeilingTokens: 8_192,
    transport: async (url, init) => {
      sent.push({ url: String(url), init });
      return answer(String(url));
    },
  });
  return { boundary, guard, sent };
}

/** The Messages API's answer: the arm submits an outing at once. */
const submitted = () =>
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

describe("a saved login that has expired", () => {
  const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
  let folder = "";
  before(() => {
    // A throwaway profile, as `ant auth login` lays one out: its token expired long ago.
    folder = mkdtempSync(path.join(os.tmpdir(), "replaybench-login-"));
    mkdirSync(path.join(folder, "configs"));
    mkdirSync(path.join(folder, "credentials"));
    writeFileSync(
      path.join(folder, "configs", "fixture.json"),
      JSON.stringify({ version: "1.0", authentication: { type: "user_oauth", client_id: "fixture-client" } }),
    );
    const credentials = path.join(folder, "credentials", "fixture.json");
    writeFileSync(
      credentials,
      JSON.stringify({
        version: "1.0",
        type: "oauth_token",
        access_token: "fixture-expired",
        refresh_token: "fixture-refresh",
        expires_at: 1,
      }),
    );
    chmodSync(credentials, 0o600);
    for (const name of NAMES) delete process.env[name];
    process.env.ANTHROPIC_CONFIG_DIR = folder;
    process.env.ANTHROPIC_PROFILE = "fixture";
  });
  after(() => {
    for (const name of NAMES) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    rmSync(folder, { recursive: true, force: true });
  });

  test("is not renewed through the boundary, and the run is the boundary's stop, not the model's failure", async () => {
    const { boundary, guard, sent } = scripted(() => {
      throw new Error("nothing should leave");
    });
    const arm = claudeArm({ fetch: boundary.fetch, model: MODEL, effort: "medium" });
    const made = await boundary.run(KEY, () => runOne(BENCH, arm, CASES[0], 0));
    assert.deepEqual(sent, [], "neither the renewal nor a model call left");
    assert.deepEqual(
      [made.record.verdict, made.record.errorCode, made.record.stoppedBy],
      ["fail", "refused:not_a_model_call", "boundary:not_a_model_call"],
    );
    assert.ok((boundary.tally(KEY).refused.not_a_model_call ?? 0) >= 1, "the refused renewal is on the run's tally");
    assert.equal(guard.spentMicrousd, 0);
  });

  test("is not checked anywhere but the run's host", async () => {
    // A review's counterexample: with the base URL pointed elsewhere, the check sent the credentials there.
    const reached: string[] = [];
    const transport = (async (input: Parameters<typeof fetch>[0]) => {
      reached.push(String(input));
      return new Response("{}", { status: 500 });
    }) as typeof fetch;
    const ways: Array<[string, string | undefined]> = [
      ["http://untrusted.invalid", "fixture-not-a-key"],
      ["https://untrusted.invalid", undefined],
    ];
    for (const [base, key] of ways) {
      process.env.ANTHROPIC_BASE_URL = base;
      if (key) process.env.ANTHROPIC_API_KEY = key;
      try {
        const checked = await checkCredentials(MODEL, { host: HOST, transport });
        assert.ok(
          !checked.ok && checked.reason.includes(`only https://${HOST} may be reached`),
          `${base}: ${JSON.stringify(checked)}`,
        );
      } finally {
        delete process.env.ANTHROPIC_BASE_URL;
        delete process.env.ANTHROPIC_API_KEY;
      }
    }
    assert.deepEqual(reached, [], "nothing reached any host, credentials included");
  });

  test("is renewed by the check, on the run's host, and the run then needs no renewal", async () => {
    const asked: string[] = [];
    const redirects: unknown[] = [];
    const transport = (async (input: Parameters<typeof fetch>[0], init: RequestInit = {}) => {
      const url = String(input);
      asked.push(`${init.method ?? "GET"} ${url}`);
      redirects.push(init.redirect);
      if (url === `https://${HOST}/v1/oauth/token`)
        return Response.json({ access_token: "fixture-renewed", expires_in: 28_800, token_type: "Bearer" });
      if (url === `https://${HOST}/v1/models/${MODEL}`)
        return Response.json({ type: "model", id: MODEL, display_name: "Claude", created_at: "2026-01-01T00:00:00Z" });
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    assert.deepEqual(await checkCredentials(MODEL, { host: HOST, transport }), { ok: true });
    assert.deepEqual(asked, [`POST https://${HOST}/v1/oauth/token`, `GET https://${HOST}/v1/models/${MODEL}`]);
    assert.ok(
      redirects.every((redirect) => redirect === "error"),
      "the check is never redirected",
    );

    // The paid run that follows finds the renewed login, and asks the boundary for its model call only.
    const { boundary, sent } = scripted(submitted);
    const arm = claudeArm({ fetch: boundary.fetch, model: MODEL, effort: "medium" });
    const made = await boundary.run(KEY, () => runOne(BENCH, arm, CASES[0], 0));
    assert.deepEqual(boundary.tally(KEY).refused, {});
    assert.equal(made.record.errorCode, undefined);
    assert.deepEqual(
      sent.map(({ url }) => url),
      [`https://${HOST}/v1/messages`],
    );
    assert.equal(new Headers(sent[0].init.headers).get("authorization"), "Bearer fixture-renewed");
  });
});

describe("an error wrapped around the boundary's refusal", () => {
  const throwing = (error: Error) => ({
    name: "arm",
    run: async (): Promise<never> => {
      throw error;
    },
  });

  test("is the boundary's stop however deep the wrapping goes", async () => {
    for (const depth of [1, 8, 9, 40]) {
      let error: Error = new BoundaryRefusal("not_a_model_call", "fixture");
      for (let layer = 0; layer < depth; layer += 1) error = new Error(`wrapper ${layer}`, { cause: error });
      const made = await runOne(BENCH, throwing(error), CASES[0], 0);
      assert.deepEqual(
        [made.record.errorCode, made.record.stoppedBy],
        ["refused:not_a_model_call", "boundary:not_a_model_call"],
        `wrapped ${depth} deep`,
      );
    }
  });

  test("that leads back to itself is read once, and is the arm's failure", async () => {
    const first = new Error("first");
    const second = new Error("second", { cause: first });
    (first as { cause?: unknown }).cause = second;
    const made = await runOne(BENCH, throwing(first), CASES[0], 0);
    assert.deepEqual([made.record.errorCode, made.record.stoppedBy], ["arm_threw", undefined]);
  });

  test("whose cause a getter makes up as it is read is not followed, so the walk ends", async () => {
    // A review's counterexample: each read of `cause` made a new error, and the walk never ended.
    const endless = (): Error => {
      const error = new Error("again");
      Object.defineProperty(error, "cause", { get: endless });
      return error;
    };
    const made = await runOne(BENCH, throwing(endless()), CASES[0], 0);
    assert.deepEqual([made.record.errorCode, made.record.stoppedBy], ["arm_threw", undefined]);
  });
});
