// A process that dies in the middle of a paid call. It runs a stage of two runs. The first finishes;
// the second's call is written to the journal and sent, and the process is killed with SIGKILL before
// the call can come back, so nothing gets the chance to clean up.

import { createBoundary, openAIResponses, openJournalFile, runStage, SpendGuard } from "../../src/index.js";
import {
  CRASH_BENCH,
  CRASH_HEADER,
  CRASH_HOST,
  CRASH_PRICES,
  CRASH_ROWS,
  crashArm,
  MODEL_ANSWER,
} from "./crash-bench.js";

const path = process.argv[2];
const opened = openJournalFile(path, CRASH_HEADER);
if (!opened.ok) {
  console.error(opened.reason);
  process.exit(3);
}
const guard = SpendGuard.resumed(1_000_000, opened.state.spentNano);
let calls = 0;
const boundary = createBoundary({
  host: CRASH_HOST,
  adapter: openAIResponses,
  models: { "deploy-a": "model-a" },
  prices: CRASH_PRICES,
  guard,
  write: opened.write,
  outputCeilingTokens: 1_000,
  transport: async () => {
    calls += 1;
    if (calls === 2) {
      process.kill(process.pid, "SIGKILL");
      await new Promise(() => {});
    }
    return new Response(JSON.stringify(MODEL_ANSWER), { status: 200 });
  },
});
await runStage({
  bench: CRASH_BENCH,
  rows: CRASH_ROWS,
  arms: { paid: crashArm(boundary.fetch) },
  guard,
  journal: opened.state,
  write: opened.write,
  boundary,
  worstCaseMicrousd: () => 10_000,
});
console.log("the process was not killed");
