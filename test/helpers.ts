// Shared fixtures for the tests. Nothing here reaches a network or costs anything.

import assert from "node:assert/strict";
import {
  createBoundary,
  headerLine,
  openAIResponses,
  readJournal,
  SpendGuard,
  type BoundaryOptions,
  type JournalHeader,
  type JournalState,
  type PriceTable,
  type ProviderAdapter,
} from "../src/index.js";

export const HEADER: JournalHeader = {
  set: { version: "t", digest: "t" },
  code: { bench: "bench-t", arm: null },
  config: {},
};
export const KEY = "arm-a|case-a|0|1";
export const CEILING = 4_000;

export const PRICES: PriceTable = {
  "model-a": { input: 2_000, cachedInput: 100, cacheWrite: 2_500, output: 10_000, source: "test fixture" },
  "claude-test": { input: 4_000, cachedInput: 200, cacheWrite: 5_000, output: 20_000, source: "test fixture" },
};

/** A journal's text, read, and known to be readable. */
export function readOk(text: string, header: JournalHeader = HEADER): JournalState {
  const read = readJournal(text, header);
  if (!read.ok) assert.fail(read.reason);
  return read;
}

export const file = (...lines: string[]): string => lines.map((line) => `${line}\n`).join("");

export type Scripted =
  { status: number; body?: unknown } | Error | ((init: RequestInit) => Response | Promise<Response>);

export interface SetUpOptions {
  capMicrousd?: number;
  guard?: SpendGuard;
  writeFails?: (line: string) => boolean;
  adapter?: ProviderAdapter;
  host?: string;
  models?: BoundaryOptions["models"];
  prices?: PriceTable;
}

/** A boundary on a scripted transport, with everything that happened in the order it happened. */
export function setUp(script: Scripted[], more: SetUpOptions = {}) {
  const happened: string[] = [];
  const sent: Array<{ url: string; init: RequestInit; body: Record<string, any> }> = [];
  const guard = more.guard ?? new SpendGuard(more.capMicrousd ?? 10_000_000);
  const lines = [headerLine(HEADER)];
  const boundary = createBoundary({
    host: more.host ?? "fixture-resource.openai.azure.com",
    adapter: more.adapter ?? openAIResponses,
    models: more.models ?? { "deploy-a": "model-a" },
    prices: more.prices ?? PRICES,
    guard,
    outputCeilingTokens: CEILING,
    write: (line) => {
      if (more.writeFails?.(line)) throw new Error("the disk is full");
      lines.push(line);
      happened.push(`written ${JSON.parse(line).t}`);
    },
    transport: async (url, init) => {
      happened.push("sent");
      sent.push({ url: String(url), init, body: JSON.parse(String(init.body)) });
      const next = script.shift();
      if (next === undefined) throw new Error("the scripted transport ran out of answers");
      if (next instanceof Error) throw next;
      if (typeof next === "function") return next(init);
      return new Response(JSON.stringify(next.body ?? {}), {
        status: next.status,
        headers: { "content-type": "application/json" },
      });
    },
  });
  return { boundary, guard, happened, sent, lines, journal: () => readOk(lines.map((line) => `${line}\n`).join("")) };
}

/** How a request ended at the boundary: sent, refused (and why), or thrown. */
export async function outcomeOf(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return "sent";
  } catch (error) {
    const named = error as { name?: string; why?: string };
    return named.name === "BoundaryRefusal" ? String(named.why) : `threw ${String(named.name)}`;
  }
}
