// The smallest whole benchmark: one world, two tools, one case, two checks, one arm.
// Run it with `npx tsx examples/minimal.ts`. In your own code, import from "replaybench".

import { digestFiles, freeze, runArm, type Arm, type Bench } from "../src/index.js";

// A world is data; its tools are pure functions of it.
type Town = { places: Array<{ ref: string; open: boolean }> };
const tools = {
  search: (town: Town, _asked: { text: string }) => ({
    status: "ok",
    results: town.places.map(({ ref }) => ({ ref })),
  }),
  hours: (town: Town, asked: { ref: string }) => ({
    status: "ok",
    open: town.places.some((place) => place.ref === asked.ref && place.open),
  }),
};
type Outcome = { picked: string | null };

// Cases name their checks as data, so the frozen set's digest covers what each one expects.
const cases = [
  {
    id: "find-open",
    request: "somewhere open",
    world: "town",
    expect: [{ check: "picked_open" }, { check: "from_search" }],
  },
];
const worlds = {
  town: {
    places: [
      { ref: "shut", open: false },
      { ref: "open", open: true },
    ],
  },
};

const bench: Bench<Town, typeof tools, Outcome> = {
  frozen: freeze({ version: "1.0.0", cases, worlds }),
  // The code that answers and grades, by digest: every verdict names it.
  code: digestFiles(new URL(".", import.meta.url), ["minimal.ts"]),
  cases,
  worlds,
  tools,
  checks: {
    // Decided from the world itself, not from the arm's account of it.
    picked_open: (_spec, { outcome, world }) => ({
      pass: world.places.some((place) => place.ref === outcome.picked && place.open),
      reason: `picked ${String(outcome.picked)}`,
    }),
    // Read from the world's own record of the run: a place the arm made up fails.
    from_search: (_spec, { outcome, session }) => ({
      pass: session.returnedRefs().includes(String(outcome.picked)),
      reason: "every place came from a search in this run",
    }),
  },
  failedOutcome: () => ({ picked: null }),
};

// The arm under test sees the request and the tools, nothing else.
const careful: Arm<Town, typeof tools, Outcome> = {
  name: "careful",
  async run({ tools: bound }) {
    const found = bound.search({ text: "anything open" }) as { results?: Array<{ ref: string }> };
    const open = (found.results ?? []).find((row) => (bound.hours({ ref: row.ref }) as { open?: boolean }).open);
    return { outcome: { picked: open?.ref ?? null } };
  },
};

const result = await runArm(bench, careful);
console.log(
  `${result.summary.delivered} of ${result.summary.runs} delivered, set ${bench.frozen.version} (${bench.frozen.digest.slice(0, 12)}), graded by ${bench.code.slice(0, 12)}`,
);
