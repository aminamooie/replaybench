// The prices the paid arm is held to, in nano-dollars per token. They are part of a paid run's
// configuration, and its journal records them: a journal is reused only under the same prices.
//
// Check them against the provider's current price page before a paid run: a stale price makes the cap
// a guess. A workspace that keeps inference to the US pays 1.1 times every rate, and its answers say so
// ("us").

import { perMillion, type PriceTable } from "../../src/index.js";

export const PRICES: PriceTable = Object.freeze({
  "claude-opus-5-5": {
    input: perMillion(4),
    cachedInput: perMillion(0.2),
    cacheWrite: perMillion(5),
    output: perMillion(20),
    regions: { us: 1.1 },
    source:
      "Anthropic API list price: $4 input, $0.20 cache read, $5 five-minute cache write, $20 output, per million tokens; US-only inference 1.1x on every category",
    asOf: "2026-12-09",
  },
  "claude-sonnet-5-5": {
    input: perMillion(2),
    cachedInput: perMillion(0.1),
    cacheWrite: perMillion(2.5),
    output: perMillion(10),
    regions: { us: 1.1 },
    source:
      "Anthropic API list price: $2 input, $0.10 cache read, $2.50 five-minute cache write, $10 output, per million tokens; US-only inference 1.1x on every category",
    asOf: "2026-12-09",
  },
});
