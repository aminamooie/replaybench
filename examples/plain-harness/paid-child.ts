// One start of a paid stage in a process of its own, so that it can be killed in the middle of a call
// (`faults.ts`). Its model calls go to the scripted provider listening on this machine.
//
//   tsx paid-child.ts plain <results file> <port> <cap in micro-dollars>
//   tsx paid-child.ts replaybench <journal> <port> <cap in micro-dollars> [again]

import { startPlain, startReplaybench } from "./paid.js";
import type { Transport } from "./plain.js";

const [harness, file, port, cap, again] = process.argv.slice(2);

/** The provider on this machine, at the path the call was for. */
const transport: Transport = (url, init) =>
  fetch(`http://127.0.0.1:${port}${new URL(url).pathname}`, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
  });

if (harness === "plain") await startPlain(file, transport, Number(cap));
else if (harness === "replaybench") await startReplaybench(file, transport, Number(cap), { again: again === "again" });
else {
  console.error(`No harness called "${harness}".`);
  process.exit(2);
}
