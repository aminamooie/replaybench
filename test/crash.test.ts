// A real crash, not a replayed one: a child process is killed with SIGKILL in the middle of a paid
// call. Reading its journal back must find everything it spent (the call in flight at the most it
// could have cost), and starting the stage again must pay for nothing twice.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createBoundary, openAIResponses, openJournalFile, runStage, SpendGuard } from "../src/index.js";
import {
  CRASH_BENCH,
  CRASH_HEADER,
  CRASH_HOST,
  CRASH_PRICES,
  CRASH_ROWS,
  crashArm,
  MODEL_ANSWER,
} from "./fixtures/crash-bench.js";

test("a process killed in the middle of a paid call loses nothing it spent, and nothing is paid for twice", async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "replaybench-crash-"));
  const journalPath = path.join(folder, "journal.jsonl");
  try {
    const child = spawnSync(
      process.execPath,
      ["--import", "tsx", fileURLToPath(new URL("./fixtures/crash-child.ts", import.meta.url)), journalPath],
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        encoding: "utf8",
      },
    );
    assert.equal(
      child.signal,
      "SIGKILL",
      `the child was meant to be killed mid-call; it said: ${child.stdout}${child.stderr}`,
    );
    assert.ok(existsSync(`${journalPath}.lock`), "it died holding the journal");
    const lines = readFileSync(journalPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).t);
    assert.deepEqual(
      lines,
      ["header", "run", "dispatch", "settled", "result", "run", "dispatch"],
      "the second call was announced, and never settled",
    );

    // Opened again: the dead holder's mark is taken over, and what it spent is all there.
    const opened = openJournalFile(journalPath, CRASH_HEADER);
    assert.ok(opened.ok);
    const { state } = opened;
    assert.deepEqual([[...state.done], state.interrupted], [["paid|first|0|0"], ["paid|second|0|0"]]);
    const [settled] = state.runs.get("paid|first|0|0")!.calls;
    const [inFlight] = state.runs.get("paid|second|0|0")!.calls;
    assert.equal(inFlight.costNano, undefined);
    assert.equal(
      state.spentNano,
      settled.costNano! + inFlight.reservedNano,
      "the call in flight is counted at the most it could have cost",
    );
    assert.equal(state.uncertainNano, inFlight.reservedNano, "and marked as not known");

    // Started again: the finished run is not made again, nor the interrupted one, and nothing is sent.
    const guard = SpendGuard.resumed(1_000_000, state.spentNano);
    let sent = 0;
    const boundary = createBoundary({
      host: CRASH_HOST,
      adapter: openAIResponses,
      models: { "deploy-a": "model-a" },
      prices: CRASH_PRICES,
      guard,
      write: opened.write,
      outputCeilingTokens: 1_000,
      transport: async () => {
        sent += 1;
        return new Response(JSON.stringify(MODEL_ANSWER), { status: 200 });
      },
    });
    const result = await runStage({
      bench: CRASH_BENCH,
      rows: CRASH_ROWS,
      arms: { paid: crashArm(boundary.fetch) },
      guard,
      journal: state,
      write: opened.write,
      boundary,
      worstCaseMicrousd: () => 10_000,
    });
    opened.close();
    assert.deepEqual([result.alreadyDone, result.ran, result.interrupted, sent], [1, 0, ["paid|second|0|0"], 0]);
    assert.equal(
      guard.spentMicrousd,
      Math.ceil(state.spentNano / 1_000),
      "and the cap still has what the dead process may have spent taken out of it",
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
