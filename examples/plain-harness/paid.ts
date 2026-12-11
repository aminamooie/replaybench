// One start of a paid stage over the whole set, through either harness: the scripted agent, its model
// calls carried by `transport` to the scripted provider. A stage is started again from what its file
// says, as it would be after a stop or a crash.

import {
  againLine,
  anthropicMessages,
  createBoundary,
  frozenRunList,
  openJournalFile,
  runStage,
  SpendGuard,
  type JournalHeader,
  type StageResult,
} from "../../src/index.js";
import { BENCH, BENCH_CODE } from "../city-outings/bench.js";
import { CASES, FROZEN } from "../city-outings/cases.js";
import { CHECKS } from "../city-outings/checks.js";
import { PRICES } from "../city-outings/prices.js";
import { AGENTS_CODE, MAX_TOKENS, MODEL, modelAgent, PROVIDER_HOST } from "./agents.js";
import { meteredFetch, runPlain, type Transport } from "./plain.js";

export const PAID_HEADER: JournalHeader = {
  set: FROZEN,
  code: { bench: BENCH_CODE, arm: AGENTS_CODE },
  config: { demo: "plain-harness", model: MODEL, outputCeilingTokens: MAX_TOKENS, price: PRICES[MODEL] },
};

export const PAID_ROWS = frozenRunList(CASES).map((row) => ({ arm: "agent", ...row, repeat: 0 }));

/** The plain harness: its results file, its cap checked before each call. */
export const startPlain = (file: string, transport: Transport, capMicrousd: number) =>
  runPlain(modelAgent(meteredFetch(transport, { file, capMicrousd, prices: PRICES })), { checks: CHECKS, file });

/** replaybench: its journal, the cap held call by call at the boundary. `again` is the decision to make the
 * runs an earlier start left interrupted again: replaybench never does on its own, since a call of one may
 * have been billed. */
export async function startReplaybench(
  path: string,
  transport: Transport,
  capMicrousd: number,
  options: { again?: boolean } = {},
): Promise<StageResult> {
  let opened = openJournalFile(path, PAID_HEADER);
  if (!opened.ok) throw new Error(opened.reason);
  if (options.again && opened.state.interrupted.length) {
    for (const key of opened.state.interrupted) opened.write(againLine(key));
    opened.close();
    opened = openJournalFile(path, PAID_HEADER);
    if (!opened.ok) throw new Error(opened.reason);
  }
  const { state, write, close } = opened;
  try {
    const guard = SpendGuard.resumed(capMicrousd, state.spentNano, state.stopped);
    const boundary = createBoundary({
      host: PROVIDER_HOST,
      adapter: anthropicMessages,
      models: { [MODEL]: MODEL },
      prices: PRICES,
      guard,
      write,
      outputCeilingTokens: MAX_TOKENS,
      transport,
    });
    const agent = modelAgent(boundary.fetch);
    return await runStage({
      bench: BENCH,
      rows: PAID_ROWS,
      arms: { [agent.name]: agent },
      guard,
      journal: state,
      write,
      boundary,
      clock: () => 0,
    });
  } finally {
    close();
  }
}
