// A two-run stage for the crash test: each run makes one paid call through the boundary.

import type { Arm, Bench, JournalHeader, PriceTable, RunIdentity } from "../../src/index.js";

type World = Record<string, never>;
const tools = { noop: (_world: World, _asked: Record<string, never>) => ({ status: "ok" }) };
type Tools = typeof tools;
type Outcome = { answered: boolean };

export const CRASH_HEADER: JournalHeader = {
  set: { version: "crash", digest: "crash" },
  code: { bench: "crash-bench", arm: null },
  config: { arm: "paid" },
};

export const CRASH_BENCH: Bench<World, Tools, Outcome> = {
  frozen: CRASH_HEADER.set,
  code: CRASH_HEADER.code.bench,
  cases: [
    { id: "first", request: "one", world: "w", expect: [{ check: "answered" }] },
    { id: "second", request: "two", world: "w", expect: [{ check: "answered" }] },
  ],
  worlds: { w: {} },
  tools,
  checks: { answered: (_spec, { outcome }) => ({ pass: outcome.answered, reason: "it answered" }) },
  failedOutcome: () => ({ answered: false }),
};

export const CRASH_ROWS: RunIdentity[] = [
  { arm: "paid", caseId: "first", wording: 0, repeat: 0 },
  { arm: "paid", caseId: "second", wording: 0, repeat: 0 },
];

export const CRASH_PRICES: PriceTable = {
  "model-a": { input: 2_000, cachedInput: 100, cacheWrite: 2_500, output: 10_000 },
};

export const CRASH_HOST = "fixture.example.com";

export const MODEL_ANSWER = {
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

/** An arm that makes one model call per run, through the fetch it is given. */
export const crashArm = (send: typeof fetch): Arm<World, Tools, Outcome> => ({
  name: "paid",
  async run() {
    await send(`https://${CRASH_HOST}/v1/responses`, {
      method: "POST",
      body: JSON.stringify({ model: "deploy-a", input: [{ role: "user", content: "hello" }] }),
    });
    return { outcome: { answered: true } };
  },
});
