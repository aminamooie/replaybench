// The scripted provider the paid demonstrations run against. It answers every call with the same
// usage, so every answered call costs the same, and it keeps its own bill: a call it ran is billed
// whether or not anyone is left to read the answer. An overloaded answer (529) ran nothing and is not.
//
// The process-kill demonstration needs the provider outside the process that dies, so it is also an
// HTTP server on this machine (`startProvider`). It bills each call it receives, and can kill the
// process that sent one instead of answering it.

import type { ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { PRICES } from "../city-outings/prices.js";
import { MODEL } from "./agents.js";

const USAGE = { input_tokens: 1_000, output_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };

/** What every answered call costs at the example's prices, in micro-dollars. */
export const CALL_MICROUSD =
  (USAGE.input_tokens * PRICES[MODEL].input + USAGE.output_tokens * PRICES[MODEL].output) / 1_000;

const ANSWER = JSON.stringify({
  id: "msg",
  type: "message",
  role: "assistant",
  model: MODEL,
  content: [{ type: "text", text: "Noted." }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: USAGE,
});

export const answered = (): Response =>
  new Response(ANSWER, { status: 200, headers: { "content-type": "application/json" } });

/** Overloaded: the provider ran nothing. The SDK waits as long as the provider asks before it tries again. */
export const overloaded = (): Response =>
  Response.json(
    { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
    { status: 529, headers: { "retry-after-ms": "1" } },
  );

/** A provider in this process: each call answered by `script`, given the call's number from 0. */
export function scripted(script: (call: number) => Response): {
  transport: (url: string, init: RequestInit) => Promise<Response>;
  billedMicrousd: () => number;
} {
  let calls = 0;
  let billed = 0;
  return {
    transport: async () => {
      const response = script(calls++);
      if (response.ok) billed += CALL_MICROUSD;
      return response;
    },
    billedMicrousd: () => billed,
  };
}

export interface Provider {
  port: number;
  /** What it billed since the last `reset`. */
  billedMicrousd(): number;
  reset(): void;
  /** Kill `child` when it sends its nth call from the last `reset` (from 1), instead of answering it. */
  killOnCall(n: number, child: ChildProcess): void;
  close(): Promise<void>;
}

export async function startProvider(): Promise<Provider> {
  let received = 0;
  let billed = 0;
  let kill: { at: number; child: ChildProcess } | null = null;
  const server = createServer((request, response) => {
    request.on("error", () => {});
    response.on("error", () => {});
    request.resume();
    request.on("end", () => {
      received += 1;
      billed += CALL_MICROUSD;
      if (kill && received === kill.at) {
        // Killed while it waits for this answer. The call ran, and is billed.
        kill.child.kill("SIGKILL");
        return;
      }
      response.writeHead(200, { "content-type": "application/json" }).end(ANSWER);
    });
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  // Fail explicitly on machines that forbid binding local sockets.
  await new Promise<void>((resolve, reject) => {
    const failed = (error: Error) =>
      reject(new Error("The fault demo needs a local loopback socket: " + error.message, { cause: error }));
    server.once("error", failed);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", failed);
      resolve();
    });
  });
  return {
    port: (server.address() as AddressInfo).port,
    billedMicrousd: () => billed,
    reset: () => {
      received = 0;
      billed = 0;
      kill = null;
    },
    killOnCall: (n, child) => {
      kill = { at: n, child };
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
