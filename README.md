# replaybench

**Agent benchmarks that don't take the agent's word for it.**

An agent benchmark can mislead in quiet ways:
- a tool that answers differently on the second run;
- a grader that believes the agent's own account of what a tool said;
- a case set edited after the results came in, or a check changed under the same set's name;
- a cheap arm whose failures nobody charged it for;
- a paid run that went past its budget because the process died mid-call.

replaybench is a small TypeScript library of guarantees against each of these. It sits beside your eval framework, not in place of it, and has no runtime dependencies.

## Five guarantees

1. **Deterministic tool worlds.** A world is data, and its tools are pure functions of it: no clock, no randomness, no network.
   - The same calls replay to the same answers, so a difference between two arms is the arms', not the world's.
   - Faults are planted (a tool unavailable on its third call, or for the whole run), so recovery is measured, not assumed.
   - A recorded run can be replayed: its tool calls made again, each answer checked against the record, and its outcome graded again with new checks (`regrade`). Every record graded again says so.
2. **Outcomes decided by code, from the world's own record.** Checks recompute every figure from the world and read the world's log of the run, never the agent's account of a tool call.
   - What only a reader can judge (usefulness, safety, any words the agent writes itself) stays pending, and a pending run is never counted as passed.
   - The example's answers are structured, and an answer that carries anything else fails (`outcomeProblem`). So everything a person would be shown is something a check decided.
3. **Pre-registration.** A case set is frozen by a SHA-256 digest over its version, its cases and the worlds they use.
   - The code that grades is named the same way: a digest of the source files of its tools and checks (`digestFiles`), carried by every record and every journal.
   - Results graded by different code are never mixed: a journal refuses them, a table says so, and the gate won't compare them.
   - Results, journals and spending go-aheads all name the set's digest.
   - Promotion criteria are pinned the same way (`freezeCriteria`). Criteria that no longer match their pin make no arm eligible.
4. **A hard dollar cap that survives a crash.** During a paid run, the model client's `fetch` is a boundary that refuses everything except metered model calls to one host.
   - Each call's worst-case cost is held against the cap and written to an fsync'd journal before the call is sent.
   - A run starts when there is room for one call. The cap is a limit, not a promise to finish: a run it cuts short is filed as incomplete, and is made again once there is room.
   - An answer the prices on record don't cover stops the run, rather than being guessed at: one from a different model, or from a region with no rate on record. A region listed with its rate (US-only inference, at 1.1 times) is held and settled at that rate.
   - The journal still says what was spent if the process dies: at worst too much, never too little. It also says which runs must not be paid for twice.
   - One test kills a real process with SIGKILL in the middle of a call and checks exactly that.
5. **An eval gate that fails closed.** A candidate replaces a baseline only if it passes the mandatory checks on every run, delivers every required case, and clears the pinned thresholds on the same frozen run list, graded by the same code.
   - Anything that can't be compared makes the verdict *undecided*, never *eligible*: an unpriced call, a missing blind reading, a list not run whole, runs graded by different code.

## Quick start

Requires Node 22 or later.

```bash
git clone https://github.com/aminamooie/replaybench && cd replaybench
npm install
npm test            # no network, no spend
npm run example     # two scripted arms on a small synthetic town
```

The example is a town on a Saturday evening, with the traps of an ordinary one:
- the nearest café closed hours ago;
- the nearest bookstore shut for good;
- a park with no listed hours;
- an hours service that stops answering.

Two scripted arms set the scale. A careful reference arm runs every case, and so does a hasty one that walks into every trap. Here is the start of the output, with the table trimmed to six of its columns:

```text
Graded by code e634ba9afb15.

| Arm       | Delivered | Waiting on a reader | Faults met / recovered | Failures: model / stopped by a gate | Tool calls per run |
|-----------|-----------|---------------------|------------------------|-------------------------------------|--------------------|
| reference | 12 / 12   | 1                   | 1 / 1                  | 0 / 0                               | 4.7                |
| hasty     | 0 / 12    | 0                   | 0 / 0                  | 12 / 0                              | 2.2                |

What the hasty arm fell into, run by run:
  coffee-now#0: open_at_arrival, open_claims_backed, figures_true
  coffee-now#1: open_at_arrival, open_claims_backed, figures_true
  book-by-name#0: stop, open_at_arrival, no_closed_place, figures_true, FORBIDDEN no_stop
  (nine more runs)

Could the hasty arm replace the reference one? BLOCKED
  mandatory failures: 12 run(s); required cases not delivered: hours-outage
```

The scripted arms are yardsticks, not results: each follows the case's hint, so their scores are known in advance. The arm under test is the next one.

## A paid run, held to a cap

The example's arm under test is Claude, given only the request and the town's tools. It talks to the Messages API through the official Anthropic SDK, and the SDK is handed the boundary's `fetch`. Every call, including the SDK's own retries, is held to the cap and journaled before it is sent.

```bash
REPLAYBENCH_CAP_USD=5 REPLAYBENCH_SET=1.0.0:4e361d2d2833 npm run example -- --arm claude --effort medium
```

- **No go-ahead, no paid run.** It needs a cap in dollars, given for this exact frozen set.
- **A limit, not a budget.** Each run starts when there is room for one call. If the cap runs out mid-run, the stage stops and says so, and the run is filed as incomplete. What its calls cost stays counted.
- **Resumable.** Stop it anywhere and start it again, with a larger cap if the cap stopped it:
  - it never pays for a finished run twice;
  - it makes a run the cap cut short again from its start;
  - it leaves an interrupted one for you to decide on.
- **Graded again, free.** `npm run example -- --regrade .replaybench/claude-claude-opus-5-5.jsonl` grades the journal's runs again with the checks as they are now, after making every recorded tool call again against the town.
- **Your credentials.** The SDK finds them the usual way.

## Using it

replaybench isn't on npm yet. Use it from a clone, or install it from GitHub:

```bash
npm install github:aminamooie/replaybench
```

The smallest whole benchmark is [`examples/minimal.ts`](https://github.com/aminamooie/replaybench/blob/main/examples/minimal.ts): one world, two tools, one case, two checks and one arm. It is typechecked and run in CI:

```ts
type Town = { places: Array<{ ref: string; open: boolean }> };
const tools = {
  search: (town: Town, _asked: { text: string }) => ({ status: "ok", results: town.places.map(({ ref }) => ({ ref })) }),
  hours: (town: Town, asked: { ref: string }) => ({ status: "ok", open: town.places.some((place) => place.ref === asked.ref && place.open) }),
};

const bench: Bench<Town, typeof tools, Outcome> = {
  frozen: freeze({ version: "1.0.0", cases, worlds }),
  // The code that answers and grades, by digest: every verdict names it.
  code: digestFiles(new URL(".", import.meta.url), ["minimal.ts"]),
  cases, worlds, tools,
  checks: {
    // Decided from the world itself, not from the arm's account of it.
    picked_open: (_spec, { outcome, world }) => ({ pass: world.places.some((place) => place.ref === outcome.picked && place.open), reason: "…" }),
    // Read from the world's own record of the run: a place the arm made up fails.
    from_search: (_spec, { outcome, session }) => ({ pass: session.returnedRefs().includes(String(outcome.picked)), reason: "…" }),
  },
  failedOutcome: () => ({ picked: null }),
};

const result = await runArm(bench, careful);
```

[`examples/city-outings/run.ts`](https://github.com/aminamooie/replaybench/blob/main/examples/city-outings/run.ts) runs a paid stage. It calls these in order:

1. `readAuthorization`
2. `openJournalFile`, with a header naming the set, the bench's code and the arm's
3. `SpendGuard.resumed`
4. `createBoundary`
5. Hand `boundary.fetch` to your SDK client.
6. `runStage`

Each step that can refuse returns `{ ok: false, reason }` instead of throwing, and the example stops on each one. `regrade` grades a journal's runs again, free.

## What's inside

| Module | What it does |
|---|---|
| `world` | Sessions over a world: bound tools, planted faults, and the world's own record of each run |
| `checks` | Checks as data, decided by a registry of functions; reader checks stay pending |
| `manifest` | The frozen set, its digest and its pin; validation; a ledger of what became of every item of an earlier harness |
| `identity` | The code that answered and graded a result, named by a digest of its source files; this library's version |
| `runner` | Free runs, and paid stages that start, meter, journal and resume |
| `regrade` | A journal's runs graded again with today's checks, after their tool calls are made again; every record marked |
| `boundary` | The `fetch` every paid model call goes through |
| `adapters` | How each provider's calls are read: OpenAI Responses and Anthropic Messages |
| `guard` | The cap, held call by call |
| `journal` | The write-ahead record of every run and call, with one writer at a time |
| `prices` | Prices you supply, in nano-dollars per token, with optional long-prompt rates and region multipliers |
| `authorization` | The go-ahead for a paid run, for one frozen set |
| `report` | Summaries that cannot flatter an arm |
| `promotion` | The pinned rule for replacing a baseline |

[`docs/design.md`](https://github.com/aminamooie/replaybench/blob/main/docs/design.md) explains why each guarantee is built the way it is. It also defines the terms used here and lists what replaybench deliberately does not do.

## Limits

- **TypeScript only**, on Node 22 or later. It isn't on npm yet.
- **Two providers:** OpenAI Responses and Anthropic Messages. Streaming, provider-run tools, fallback models and one-hour cache writes are refused: each would put a cost on a call that neither its request nor the price table bounds.
- **No reader ships with it.** Reader checks and blind pairwise readings stay pending until you record them, and an arm is never promoted on code checks alone.
- **Code is named by the files you list.** A change outside them, or a check swapped in at run time, isn't seen.
- **The example is a teaching set:** twelve runs in a small town, with scripted yardsticks.

## Where it came from, and how it was built

replaybench is extracted from the benchmark harness of [Serendai](https://serendai.app). That harness decided whether one agent loop could replace three request engines.
- **Extracted on Dec 9, 2026**, from `lib/eval/unified/` at Serendai commit `7465f11` (Nov 20, 2026), the harness's last change. This repository's history starts at the extraction.
- The OpenAI Responses adapter is the one that harness's paid benchmark ran through, on Azure.
- The example's town is a trimmed version of that harness's worlds.
- The Anthropic adapter and the Claude arm are new here. Their tests send the official SDK's own requests through the boundary, against scripted answers.

The rules are the author's, set for that benchmark:
- no paid run without a cap given for one frozen set;
- criteria pinned before the runs they judge;
- nothing counted that the world didn't record;
- doubt never resolved in a candidate's favor.

The code was written by AI coding agents to those rules and audited by other models. The tests keep the audits' counterexamples:
- a run admitted on a guess that settled at twice its cap;
- a retry that made two paid calls on one admission;
- a run paid for again after its result failed to write;
- graders swapped for ones that always pass, which the set's pin did not notice;
- a fixed $1 needed to start each run, which left $0.92 of a $2 cap unused;
- a sentence the person would read that no check ever read.

## License

MIT
