// A saved login that has expired, met during a paid run. The SDK renews a login through the client's
// own fetch, which in a paid run is the boundary, and the boundary lets only model calls out. The
// renewal must not leave, and the run must be on file as stopped by the boundary: an SDK reports the
// refusal as a connection error of its own, and that is not the model's failure.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { anthropicMessages, createBoundary, runOne, SpendGuard } from "../src/index.js";
import { claudeArm } from "../examples/city-outings/arms/claude.js";
import { BENCH } from "../examples/city-outings/bench.js";
import { CASES } from "../examples/city-outings/cases.js";
import { PRICES } from "../examples/city-outings/prices.js";

const NAMES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CONFIG_DIR", "ANTHROPIC_PROFILE"] as const;

describe("a saved login that has expired", () => {
  const before_ = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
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
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    process.env.ANTHROPIC_CONFIG_DIR = folder;
    process.env.ANTHROPIC_PROFILE = "fixture";
  });
  after(() => {
    for (const name of NAMES) {
      if (before_[name] === undefined) delete process.env[name];
      else process.env[name] = before_[name];
    }
    rmSync(folder, { recursive: true, force: true });
  });

  test("is not renewed through the boundary, and the run is the boundary's stop, not the model's failure", async () => {
    const sent: string[] = [];
    const guard = new SpendGuard(1_000_000);
    const boundary = createBoundary({
      host: "api.anthropic.com",
      adapter: anthropicMessages,
      models: { "claude-opus-5-5": "claude-opus-5-5" },
      prices: PRICES,
      guard,
      write: () => {},
      outputCeilingTokens: 8_192,
      transport: async (url) => {
        sent.push(String(url));
        throw new Error("nothing should leave");
      },
    });
    const arm = claudeArm({ fetch: boundary.fetch, model: "claude-opus-5-5", effort: "medium" });
    const key = "claude:claude-opus-5-5|coffee-now|0|0";
    const made = await boundary.run(key, () => runOne(BENCH, arm, CASES[0], 0));
    assert.deepEqual(sent, [], "neither the renewal nor a model call left");
    assert.deepEqual(
      [made.record.verdict, made.record.errorCode, made.record.stoppedBy],
      ["fail", "refused:not_a_model_call", "boundary:not_a_model_call"],
    );
    assert.ok((boundary.tally(key).refused.not_a_model_call ?? 0) >= 1, "the refused renewal is on the run's tally");
    assert.equal(guard.spentMicrousd, 0);
  });
});
