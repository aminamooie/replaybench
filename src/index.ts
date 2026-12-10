// replaybench: agent benchmarks that don't take the agent's word for it.
//
//   world.ts          deterministic tool worlds, and the world's own record of each run
//   checks.ts         outcomes decided by code; what only a reader can judge stays pending
//   manifest.ts       the frozen set, named by version and digest; the source ledger
//   identity.ts       the code that answered and graded a result, named by digest
//   runner.ts         free runs, and paid stages that never pay for a run twice
//   regrade.ts        recorded runs graded again with today's checks, and marked as such
//   prices.ts         prices the operator supplies, in nano-dollars per token
//   adapters.ts       how each provider's model calls are read
//   guard.ts          the cap, held call by call
//   authorization.ts  the go-ahead for a paid run, for one frozen set
//   boundary.ts       the fetch every paid model call goes through
//   journal.ts        the write-ahead record of every run and call, crash-safe
//   report.ts         summaries that cannot flatter an arm
//   promotion.ts      the pre-registered rule for replacing a baseline

export * from "./adapters.js";
export * from "./authorization.js";
export * from "./boundary.js";
export * from "./checks.js";
export * from "./guard.js";
export * from "./identity.js";
export * from "./journal.js";
export * from "./manifest.js";
export * from "./prices.js";
export * from "./promotion.js";
export * from "./regrade.js";
export * from "./report.js";
export * from "./runner.js";
export * from "./stable.js";
export * from "./world.js";
