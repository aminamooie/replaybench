# replaybench

**Replaybench lets developers test an AI agent again without paying for another
model run.** This TypeScript library records tool calls and their results, then
replays them so you can check what evidence the agent used and try a different
scoring rule.

I built it while developing a planning app. If a user wants to go out for dinner
and finish the evening at home, should the agent ask where to start? The answer determined
whether the app passed one of my release checks. You can [revisit that decision](#an-agent-delivers-every-answer-and-still-misses-a-release-rule)
using the original calls. You can also simulate a crash and see how a lost
reply affects the budget for the next run.

Node 22+ · ESM · zero runtime dependencies · [Build history](#where-it-came-from-and-how-it-was-built)

[Run it offline](#quick-start) · [Copy a benchmark](#using-it) · [See five failures](#against-a-minimal-baseline) · [Trust boundaries](#limits)

### A process dies after the call goes out

<picture>
  <source media="(max-width: 600px)" srcset="docs/figures/budget-tradeoff-small.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/figures/budget-tradeoff-dark.svg">
  <img src="docs/figures/budget-tradeoff.svg" alt="After a crash and a restart under a $0.15 cap: what each harness was billed, what it counted against the cap, and how many runs it finished">
</picture>

The process sends a paid request and crashes before it can save the reply.
After restart, the basic runner assumes that money is still available. In this
scripted demonstration it records 15 cents in spending while the simulated bill
reaches **16 cents**, one cent over budget.

Replaybench sets aside the maximum possible charge before sending the request.
On restart, the total counts both known costs and the unresolved reservation,
using `$0.1156` of the 15-cent limit.
The simulated bill stops at **9 cents**. The cost of that caution is three fewer
completed runs (four versus seven). The basic runner omits these safeguards
deliberately. Both runners encounter the same scripted failures.

### An agent delivers every answer and still misses a release rule

The agent asked three times where someone was starting from. The pharmacy
case allowed a question. The dinner and café cases did not. Both requests
left room for interpretation. [Review the actual questions](results/questions.md)
and change either allowance in the [offline explorer](results/questions.html).

| Question rule over 12 recorded runs | Original | Allow one disputed question | Allow both |
|---|---:|---:|---:|
| Runs above their allowance | 2 (16.7%) | 1 (8.3%) | 0 |
| Within the 5% limit | No | No | Yes |

Only this metric changes. The recorded release decision stays blocked.

## Quick start

Requires Node 22 or later. The fault demonstration and its tests bind a temporary loopback socket. The recorded decision can run without one.

```bash
git clone https://github.com/aminamooie/replaybench && cd replaybench
npm ci
npm run decision    # regrade 12 saved runs and explain the gate, no API key
npm run questions   # inspect the case assumptions behind two flags
npm run retrieval   # a number stays true while the cited source expires
npm test            # no network, no spend
npm run example     # two scripted arms on a small synthetic town
npm run faults      # the fault demonstrations: a minimal baseline beside replaybench
```

**Try the saved decision first.** It prints `BLOCKED`. The recorded Claude Opus 5.5 run
on December 10, 2026 cost $0.7732 over 54 calls. Replaying the calls reproduces
all 12 deliveries, 11 outright passes and one case that still needs a reader. Two
runs exceeded their question allowance (16.7%, above the 5% limit). One known failure
is sufficient to block promotion even though reader preference is still unknown.

| Gate result | What the owner knows |
|---|---|
| `BLOCKED` | At least one mandatory check, required delivery or threshold failed. |
| `UNDECIDED` | None failed, and some required evidence or a valid pin is missing. |
| `ELIGIBLE` | All requirements cleared. A person still decides whether to release. |

For a machine-readable record, run `npm run --silent decision -- --json`.
Add `--enforce` for exit 3 on blocked and 4 on undecided. The default exit status
reports whether the inspection succeeded. An invalid input or flag exits 2.
The reference is a fresh local script. Its zero model cost and variable execution time
make the cost and latency ratios unsuitable for ranking models. [Inspect the saved record](https://github.com/aminamooie/replaybench/blob/main/results/README.md).

**A second example for search teams.** The answer is still nine seconds after a manual
changes. The old citation has expired. [Compare four retrieval policies](https://github.com/aminamooie/replaybench/tree/main/examples/retrieval)
and inspect the follow-up that catches a hidden conflict at the cost of sometimes declining a
valid answer. A [separate example](https://github.com/aminamooie/replaybench/blob/main/examples/retrieval/pages.md)
shows when retrying a missing page recovers a decision and when to leave it open.
All notes, requests and policies here are synthetic.

The original example is a town on a Saturday evening, with the traps of an ordinary one:
- the nearest café closed hours ago;
- the nearest bookstore shut for good;
- a park with no listed hours;
- an hours service that stops answering.

[`examples/city-outings`](https://github.com/aminamooie/replaybench/blob/main/examples/city-outings/README.md) lists every trap and case. Two scripted arms set the scale: a careful reference arm, and a hasty one that walks into every trap.

<details>
<summary>The start of its output, with the table trimmed to six of its columns</summary>

```text
Criteria 1.0.0, digest f2344f6d1fed4d9d1ab66efd15c52b5c8004f216c101839d270ee4a7864e4d95.
Case set 1.0.0, digest 4e361d2d2833ca944a031753db4000461fd20a3fc065b61a1b2357dadf79aabe.
Graded by code 5d0fcd8b0065 (replaybench 0.1.0).

| Arm       | Delivered | Waiting on a reader | Faults met / recovered | Failures: model / stopped by a gate | Tool calls per run |
|-----------|-----------|---------------------|------------------------|-------------------------------------|--------------------|
| reference | 12 / 12   | 1                   | 1 / 1                  | 0 / 0                               | 4.7                |
| hasty     | 0 / 12    | 0                   | 0 / 0                  | 12 / 0                              | 2.2                |

- reference: 1 run(s) pass every code check and still wait on a reader; they are not passed outright.

What the hasty arm fell into, run by run:
  coffee-now#0: open_at_arrival, open_claims_backed, figures_true
  coffee-now#1: open_at_arrival, open_claims_backed, figures_true
  book-by-name#0: stop, open_at_arrival, no_closed_place, figures_true, FORBIDDEN no_stop
  (nine more runs)

Could the hasty arm replace the reference one? BLOCKED
  mandatory failures: 12 run(s); required cases not delivered: hours-outage
```

</details>

- **Delivered** means the run passed every code check. A run still waiting on a reader counts as delivered, but not as passed.
- **The set's name**, for a paid go-ahead, is its version and the first 12 characters of its digest: `1.0.0:4e361d2d2833`.
- **The scripted arms are yardsticks, not results:** each follows the case's hint, so their scores are known in advance. The arm under test is the next one.

## Five guarantees

These are conditional on the [trust assumptions and limits](#limits) below.

1. **Deterministic tool worlds.** A world is data, and its tools are pure functions of it, so a recorded run can be replayed exactly and graded again.
2. **Outcomes decided by code, from the world's own record,** never from the agent's account of a tool call. What only a reader can judge stays pending, and is never counted as passed.
3. **Pre-registration.** The case set, the promotion criteria and the code that grades are each named by a digest. Results graded by different code are never silently mixed.
4. **A hard dollar cap that survives a crash.** Each model call's worst-case cost is held against the cap, and written to an fsync'd journal, before the call is sent.
5. **An eval gate that fails closed.** Any known failure blocks. With no failures, missing evidence leaves the decision open. Only a complete comparison that clears the pinned rules is eligible.

<details>
<summary>How each safeguard works</summary>

1. **Deterministic tool worlds.** A world is data, and its tools are pure functions of it: no clock, no randomness, no network.
   - The same calls replay to the same answers, so a difference between two arms is the arms', not the world's.
   - Each run gets a frozen copy of its world: a tool that tries to change it fails loudly. Keeping clocks and randomness out of a tool is the bench's part, and a regrade notices a tool that answers differently.
   - Faults are planted (a tool unavailable on its third call, or for the whole run), so recovery is measured, not assumed.
   - A recorded run can be replayed: its tool calls made again, each answer checked against the record, and its outcome graded again with new checks (`regrade`). Every record graded again says so.
2. **Outcomes decided by code, from the world's own record.** Checks recompute every figure from the world and read the world's log of the run, never the agent's account of a tool call.
   - What only a reader can judge (usefulness, safety, any words the agent writes itself) stays pending, and a pending run is never counted as passed.
   - In the example, every field of an answer is either decided by a check or held to a closed list (a named spot, a mode, a requirement). An answer that carries anything else, or free words in a field, fails (`outcomeProblem`). So everything a person would be shown is something a check decided.
3. **Pre-registration.** A case set is frozen by a SHA-256 digest over its version, its cases and the worlds they use.
   - The code that grades is named too: a digest of the source files of its tools and checks (`digestFiles`), with this library's version. Every record and every journal carries it.
   - Results graded by different code are never silently mixed: a journal refuses them, a table marks them, and the gate won't compare them.
   - Results, journals and spending go-aheads all name the set's digest.
   - Promotion criteria are pinned the same way (`freezeCriteria`). Criteria that no longer match their pin make no arm eligible.
4. **A hard dollar cap that survives a crash.** During a paid run, the model client's `fetch` is a boundary that refuses everything except metered model calls to one host.
   - Each call's worst-case cost is held against the cap and written to an fsync'd journal before the call is sent.
   - A run starts when there is room for one call. The cap is a limit, not a promise to finish: a run it cuts short is filed as incomplete, and is made again once there is room.
   - An answer the prices on record don't cover is counted at its hold and stops the run, rather than being guessed at: one from a different model, or from a region with no rate on record. A region listed with its rate (US-only inference, at 1.1 times) is held and settled at that rate.
   - The journal still says what was spent if the process dies: at worst too much, never too little. It also says which runs must not be paid for twice.
   - One test kills a real process with SIGKILL in the middle of a model call (answered by a script, not a provider) and checks exactly that.
5. **An eval gate that fails closed.** A candidate is eligible to replace a baseline only if it passes the mandatory checks on every run, delivers every required case, and clears the pinned thresholds on the same frozen run list, graded by the same code.
   - An unpriced call, a missing blind reading, an incomplete run list or different graders can leave a comparison open. A failed threshold, mandatory failure or missing required delivery still takes precedence.

</details>

## Against a minimal baseline

`npm run faults` puts the same scripted agents, under the same faults, through two harnesses: replaybench, and [`examples/plain-harness/plain.ts`](https://github.com/aminamooie/replaybench/blob/main/examples/plain-harness/plain.ts), a deliberately minimal baseline. The baseline grades and records the usual way, and leaves replaybench's safeguards out on purpose:
- it grades each final answer against the town's truth, with every check of the example that doesn't need a record of the run;
- it appends each finished run, and each answered call's cost, to a results file;
- it checks its cap before each call;
- it counts a run whose agent threw as failed, and skips finished runs when started again.

These are controlled demonstrations of specific safeguards, not a comparison with other frameworks. They are free: the paid rows use a scripted provider on this machine, and one of them kills real processes with SIGKILL in the middle of a call.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/figures/faults-overview-dark.svg">
  <img src="docs/figures/faults-overview.svg" alt="Five injected faults, the same scripted agents: what a deliberately minimal baseline and replaybench each record">
</picture>

- **What the guarantees cost.** Holding each call at the most it could cost stops replaybench sooner: under the same cap it made 4 runs to the baseline's 7. It also counts the call lost in the crash at its hold, not at what it really cost.

<details>
<summary>The full table, and how to read it</summary>

<!-- The table below is what npm run faults prints: npm test fails if it differs. -->
| What went wrong | What really happened | Minimal baseline | replaybench |
|---|---|---|---|
| No fault injected (the control) | reference is careful; hasty walks into every trap | reference 12 of 12 delivered, hasty 1 of 12 | reference 12 of 12, hasty 0 of 12: 23 of 24 runs judged alike; not hasty's hours-outage#0, which fails only open_claims_backed |
| Right answers the agent never checked | lucky gives the reference's own answers, with no hours lookup in the run | lucky 12 of 12 delivered: it replaces the reference | 2 of 12 runs fail open_claims_backed; the gate: BLOCKED |
| A check loosened between the baseline's runs and the candidate's | hasty is graded by checks that always pass, the reference by the example's own | hasty 12 of 12 delivered, as many as the reference: it replaces the reference | the gate: UNDECIDED, graded by different code; graded again with the reference's checks, hasty delivers 0 of 12 |
| The process killed in the middle of a paid call, under a $0.1500 cap | the provider ran and billed 5 calls, $0.0500 | records 4 calls, $0.0400: the call in flight is missing | records $0.0756, counting the unresolved call at its maximum of $0.0356 |
| Then started again | the provider billed $0.1600 to the baseline, $0.0900 to replaybench | records $0.1500, billed $0.1600: over the cap by $0.0100; 7 runs made | the interrupted run made again on your say-so (it never decides that alone): records $0.1156, billed $0.0900: within the cap; 4 runs made, since a call is sent only when the most it could cost fits |
| The provider overloaded for one run (529, on both of the SDK's tries) | nothing was wrong with the agent: answered, it delivers every run | files that run as the agent's failure, and never makes it again: 11 of 12 delivered | files it as incomplete (call_failed:529) and stops; started again, makes it: 12 of 12 delivered |
| A cap that runs out, with nothing else wrong | a $0.1050 cap; each call costs $0.0100 | billed $0.1100: over the cap by $0.0050, since it checks the cap before a call, not what the call may cost | billed $0.0700: within the cap, since it holds what a call may cost (up to $0.0358) before sending it |

- **The control isn't a clean 24 of 24.** The hasty arm's hours-outage run shows a café as open without ever checking its hours. Only a check that reads the run's record catches that.
- **The provider row is the baseline at its most minimal.** A harness could make a run again when its error came from the provider. But an agent that catches the error and answers anyway looks like the model's own failure to anything outside the boundary. replaybench files that run as incomplete too (`test/provider.test.ts`).
- **The overshoot is one call here,** because the calls are made one at a time.

</details>

## A paid run, held to a cap

The example's arm under test is Claude, given only the request and the town's tools. It talks to the Messages API through the official Anthropic SDK, and the SDK is handed the boundary's `fetch`. Every call, including the SDK's own retries, is held to the cap and journaled before it is sent.

```bash
REPLAYBENCH_CAP_USD=2 REPLAYBENCH_SET=1.0.0:4e361d2d2833 npm run example -- --arm claude --effort medium
```

- **No go-ahead, no paid run.** It needs a cap in dollars, given for this exact frozen set. A cap above $200 is refused.
- **Why $2?** The run below spent $0.77. The cap allows twelve runs at the highest observed run cost of
  $0.11 each, plus the largest single-call reservation of $0.26.
- **A limit, not a budget.** Each run starts when there is room for one call. If the cap runs out mid-run, the stage stops and says so, and the run is filed as incomplete. What its calls cost stays counted.
- **A provider's failure isn't the model's.** The API may refuse a run's latest call once the SDK has stopped
  retrying (a bad key, no credit left, a rate limit, an outage), or no readable answer may come back (nothing at
  all, or one that breaks off). Either way the stage stops, and the run is filed as incomplete, not as Claude's
  failure. It's made again from its start next time.

<details>
<summary>Resuming, grading again, and credentials</summary>

- **Resumable.** Stop it anywhere and start it again, with a larger cap if the cap stopped it:
  - it never pays for a finished run twice;
  - it makes a run that was cut short (by the cap, the provider or the boundary) again from its start;
  - it leaves an interrupted one for you to decide on.
- **One journal, one experiment.** `.replaybench/claude-opus-5-5.jsonl` is resumed only under the same set, code, prices and settings. After changing any of them, grade the runs you have again, or start a new journal.
- **Graded again, free.** After fixing or adding a check, `npm run example -- --regrade .replaybench/claude-opus-5-5.jsonl` grades the runs you already paid for with the checks as they are now:
  - every recorded tool call is made again against the town first;
  - one transcript that doesn't hold, such as a call answered differently or missing, refuses the whole journal;
  - it prints the table and writes nothing.
- **Your credentials.** The SDK finds them the usual way: `ANTHROPIC_API_KEY`, or a profile from `ant auth login`.
  - The example checks them with a free request before anything is held.
  - That request also renews a saved login that has expired. Once the run starts, the boundary lets only model calls
    out, so the SDK couldn't renew it then.

</details>

## One real run: an integration check

Claude Opus 5.5, at medium effort, made every run of the frozen set on Dec 10, 2026, with commit `6dcc5d1` and a $5
cap. Its journal, and what the command printed, are in [`results/`](https://github.com/aminamooie/replaybench/blob/main/results/README.md).

<!-- The block below is the journal's own: npm test renders it from results/ and fails if it differs. -->
Case set 1.0.0, digest 4e361d2d2833ca944a031753db4000461fd20a3fc065b61a1b2357dadf79aabe.
Graded by code 5d0fcd8b0065 (replaybench 0.1.0).

| Arm | Delivered | Waiting on a reader | Unneeded questions | Faults met / recovered | Failures: model / stopped by a gate | Spend per delivered answer | Tool calls per run | Unpriced calls | Latency p50 / p95 |
|---|---|---|---|---|---|---|---|---|---|
| reference | 12 / 12 | 1 | 0 | 1 / 1 | 0 / 0 | $0.0000 | 4.7 | 0 | 0.0 s / 0.0 s |
| claude:claude-opus-5-5 | 12 / 12 | 1 | 2 | 1 / 1 | 0 / 0 | $0.0644 | 5.8 | 0 | 9.7 s / 42.6 s |

- reference: 1 run(s) pass every code check and still wait on a reader; they are not passed outright.
- claude:claude-opus-5-5: 1 run(s) pass every code check and still wait on a reader; they are not passed outright.

It spent **$0.7732**, over 54 model calls. Every call was answered on the first try and settled at what it used: none
was left counted at its worst case, and none was cut short.

- **It delivered all twelve.**
  - Eleven passed outright, and one (`active-evening`) waits on its reader check.
  - It met the planted hours outage and recovered: it gave its answer and listed the hours it couldn't check.
  - It asked about the starting point in [two cases that allowed no questions](results/questions.md).
- **So the example is a teaching set, not a hard benchmark.** It shows the guarantees at work on a real model, not
  where models fail.
- **Held to the example's own gate against the free scripted reference, the run is BLOCKED.** Two of its twelve runs
  exceeded their question allowance, over the 5% limit. A paid model cannot match a free
  script's cost or time. That is the gate working as pinned, not a ranking of Claude. The run is an integration check:
  the client, the accounting, the journal and the replay held up with a real model.
- **Free to check.**
  - `npm run example -- --regrade results/smoke-claude-opus-5-5-medium-2026-12-10.jsonl` makes every recorded tool
    call again against the town, then grades the runs with the checks as they are now.
  - `npm test` does the same, and fails if this table, the spend or the cap above stop matching the journal.

## Using it

From a clone, run `npm run verify:consumer` to pack the library, compile the README
example in a temporary ESM project and run it against the tarball. The demonstrations,
journals and tests live in the clone. To install the library from that local clone:

```bash
# In the clone, after npm ci
npm pack
# In a new project, use the actual path to the tarball
npm init -y
npm pkg set type=module
npm install /path/to/replaybench-0.1.0.tgz
npm install -D tsx
# Save the example below as minimal.ts, then run
npx tsx minimal.ts
```

The smallest whole benchmark is [`examples/minimal.ts`](https://github.com/aminamooie/replaybench/blob/main/examples/minimal.ts): one world, two tools, one case, two checks and one arm. Expect `1 of 1 delivered` followed by the case-set version and two digest prefixes. The filename matters because the example hashes its own source.

<details>
<summary>The smallest whole benchmark, in full</summary>

```ts
import { digestFiles, freeze, runArm, type Arm, type Bench } from "replaybench";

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
```

</details>

[`examples/city-outings/run.ts`](https://github.com/aminamooie/replaybench/blob/main/examples/city-outings/run.ts) runs a paid stage. It calls these in order:

1. `readAuthorization`
2. `openJournalFile`, with a header naming the set, the bench's code and the arm's
3. `SpendGuard.resumed`
4. `createBoundary`
5. Hand `boundary.fetch` to your SDK client.
6. `runStage`

`readAuthorization` and `openJournalFile` return `{ ok: false, reason }` when they refuse, and `runStage` returns the reason it stopped. Settings that aren't numbers throw before anything is sent. `regrade` grades a journal's runs again, free.

## What's inside

<details>
<summary>The modules</summary>

| Module | What it does |
|---|---|
| `world` | Sessions over a frozen copy of a world: bound tools, planted faults, and the world's own record of each run |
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

</details>

[`docs/design.md`](https://github.com/aminamooie/replaybench/blob/main/docs/design.md) explains why each guarantee is built the way it is. It also defines the terms used here and lists what replaybench deliberately does not do.

## Limits

You supply the worlds, graders, code paths to hash, price bounds and tool behavior.
Replay checks recorded tool responses against those worlds. A future model generation can
differ. A passing check only covers the behavior its author specified. The spending
boundary covers supported calls that actually pass through it. It cannot cap an entire
provider account.

- **TypeScript only**, on Node 22 or later. It isn't on npm yet.
- **Two providers:** OpenAI Responses and Anthropic Messages. Streaming, provider-run tools, fallback models and one-hour cache writes are refused: each would put a cost on a call that neither its request nor the price table bounds.
- **The cap holds only for calls through the boundary's `fetch`.** An arm that makes its own model client isn't capped; a stage stops when an arm reports more spend than the boundary saw.
- **Only the boundary can tell a provider's failure from the model's.** An arm that reports its own cost and falls
  over has its run counted as made, at the most it could cost, and the stage stops.
- **A request the API rejects because of the run itself is filed as incomplete too**, such as a 400 when the
  conversation has grown too long. It stops the stage at that run each time, and an arm can't count it as its own
  failure.
- **A run starts when there is room for one call at the run's output ceiling.** An arm that asks for less can give its own estimate (`startEstimateMicrousd`).
- **No reader ships with it.** Reader checks and blind pairwise readings stay pending until you record them. The gate never decides a pair both arms delivered without a reading. A pair only one arm delivered needs none: the answer is preferred to the non-answer.
- **Code is named by the files you list.** A change outside them, or a check swapped in at run time, isn't seen. replaybench's own code is named by its version, so between releases, pin a commit.
- **A saved login is renewed only before a paid stage starts.** One that expires during a stage ends the run in
  progress at the boundary. That run is filed as incomplete and the stage stops; starting again renews the login and
  makes the run again. A login from `ant auth login` lasted 8 hours when this was written.
- **The example is a teaching set:** twelve runs in a small town, with scripted yardsticks. Claude Opus 5.5 delivered
  all twelve.
- **No comparison with other evaluation frameworks has been made.** The fault demonstrations set replaybench beside a
  deliberately minimal baseline written for the purpose, with scripted agents and a scripted provider.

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

The early reviews supplied the following regression cases. The decision command and
synthetic search example were added after the recorded model run.

<details>
<summary>Eleven of them</summary>

- a run admitted on a guess that settled at twice its cap;
- a retry that made two paid calls on one admission;
- a run paid for again after its result failed to write;
- a key the API refused, which filed every run as the model's failure, and a second start made none of them again;
- an answer that broke off after a 200 on both of the SDK's tries, filed as the model's failure while the stage went on;
- graders swapped for ones that always pass, which the set's pin did not notice;
- a fixed $1 needed to start each run, which left $0.92 of a $2 cap unused;
- a false sentence beside a correct answer, which no check read;
- a call nobody could price, dropped from its run's record;
- a transcript with a call deleted, graded again as a pass;
- a tool that changed the world between two runs.

</details>

## License

MIT
