# replaybench

**Would you ship an agent that gets the answer right without checking its source?**

replaybench is a TypeScript library for testing agents that use tools. Replay what an agent actually did,
check the cost of each call and decide whether a change is ready to ship.

[Replay a decision](#quick-start) · [Inspect two disputed questions](results/questions.md) · [See the five fault tests](#against-a-minimal-baseline)

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/figures/faults-overview-small-dark.svg">
  <source media="(max-width: 600px)" srcset="docs/figures/faults-overview-small.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/figures/faults-overview-dark.svg">
  <img src="docs/figures/faults-overview.svg" alt="Same agents. Different measurement safeguards. In controlled demonstrations with scripted agents, a scripted provider and simulated amounts ($0 spent), 5 faults were injected while the same agents ran through a deliberately minimal baseline and through replaybench. The baseline catches 0 of 5, and replaybench 5 of 5. Right answers the agent never checked: the minimal baseline misses it (Promotes it; 12 of 12 delivered); replaybench catches it (Gate: BLOCKED; 2 runs call a place open without an hours lookup). Checks loosened before the candidate's runs: the minimal baseline misses it (Promotes it; 12 of 12, under the loosened checks); replaybench catches it (Gate: UNDECIDED; Graded by different code. Graded again: 0 of 12). Process killed mid-call, then started again: the minimal baseline misses it (Loses the call in flight; Billed $0.1600 against a $0.1500 cap); replaybench catches it (Counts it at its worst case; Billed $0.0900 against the same cap). Provider overloaded for one run: the minimal baseline misses it (Blames the agent, for good; 11 of 12 delivered); replaybench catches it (Files it as incomplete; Started again: 12 of 12 delivered). A cap that runs out: the minimal baseline misses it (Goes over the cap; Billed $0.1100 against a $0.1050 cap); replaybench catches it (Stays within the cap; Billed $0.0700 against the same cap). The cost: holding each call at its worst case stopped replaybench sooner, at 4 runs to the baseline's 7 under the same $0.1500 cap. With nothing injected, the two judge 23 of 24 runs alike. The baseline lacks these safeguards on purpose: these are controlled demonstrations, not a comparison with other frameworks.">
</picture>

## Why it exists

Agent tests can be quietly wrong: a grader that reads only the final answer passes a right answer the agent never
checked, and a crash during a paid call can leave the spending record below the bill. replaybench was extracted
from the benchmark harness of [Serendai](https://serendai.app), a proactive AI app for real-world serendipity, and
made general. There it decided, on fixed scenarios, whether one agent loop could replace three request-handling
engines.

## What you can do with it

- **Build repeatable tool worlds:** plain data, pure-function tools and planted faults.
- **Check outcomes with code** that reads the world's record of the run, not the agent's account.
- **Re-grade recorded runs** after fixing a check, with no new model call.
- **Cap paid runs:** each call's worst-case cost is reserved on disk before it is sent, so the cap survives a crash
  mid-call.
- **Decide whether a changed agent may replace the current one**, by rules fixed in advance.

## What's new

It adds four safeguards to a test harness: checks on the world's record of the run, not the agent's account; a
SHA-256 fingerprint of the grading code behind each verdict; worst-case costs counted before each call; and provider
errors kept apart from agent failures. It is not a full evaluation framework, and it is compared here only with a
deliberately minimal harness written for this repo.

## What we found

**Five faults** ([table](#against-a-minimal-baseline), [code](examples/plain-harness/faults.ts)). In five
demonstrations with scripted agents and a scripted provider, the minimal baseline missed all five faults;
replaybench caught all five. With no fault injected, the two agreed on 23 of 24 runs (two agents, 12 runs each). In
the 24th, the agent called a café open without checking its hours: replaybench failed it from the run's record, and
the baseline, which reads only the answer, passed it.

**A crash and a restart, under a $0.15 cap** (simulated dollars). Each harness was killed with SIGKILL mid-call, then
restarted. The baseline lost the call in flight and was billed $0.1600, over the cap. replaybench counted that call
at its worst case and was billed $0.0900, but finished 4 runs to the baseline's 7.

<picture>
  <source media="(max-width: 600px)" srcset="docs/figures/budget-tradeoff-small.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/figures/budget-tradeoff-dark.svg">
  <img src="docs/figures/budget-tradeoff.svg" alt="After a crash and a restart under a $0.15 cap, the minimal baseline counted $0.15 but was billed $0.16, over the cap; replaybench counted $0.1156, including the lost call at its worst case, and was billed $0.09. Its caution cost throughput: it finished 4 runs to the baseline's 7.">
</picture>

**One real run, on Claude Opus 5.5** ([journal](results/README.md)). On Dec 10, 2026, 12 runs in a small
synthetic town cost $0.77 in 54 model calls. All 12 answers passed the automated checks. Eleven passed
outright and one still needs a human reader. The release rules blocked the switch to this agent.
In [two cases](results/questions.md) it asked an unnecessary question, exceeding the 5% limit. It also
exceeded the free script’s cost limit. The local script can finish in less than one clock tick.
When this prevents a fair timing comparison, replaybench marks the timing evidence incomplete.
This small integration run cannot rank models or establish readiness for production.

## Quick start

Needs Node 22 or later; no runtime dependencies. After `npm ci`, nothing here needs an API key or spends money.

```bash
git clone https://github.com/aminamooie/replaybench && cd replaybench
npm ci
npm run decision   # re-grade the 12 recorded Claude runs and apply the example's rules
npm run faults     # the five fault demonstrations; prints the table under "Against a minimal baseline"
npm test           # run the full offline suite
```

```text
$ npm run decision   # what it printed, trimmed
Recorded integration check  /  claude:claude-opus-5-5
12/12 delivered  ·  11 passed outright  ·  1 pending a reader
54 recorded model calls  ·  $0.773196 spent in the original run  ·  0 changed verdicts
Timing uses a fresh local script. Its speed and zero model cost are not competitive baselines.
BLOCKED against the scripted reference
  fail | unneeded_questions | 2 of 12 runs (16.7%) exceeded the question allowance in the case; the limit is 5% (the baseline: 0 of 12)
  [5 lines trimmed: cost exceeds the free script’s limit and timing depends on local clock resolution,
   no side-by-side reading of the answers exists yet; and a person makes the final call]
Offline replay. No new model calls. The gate does not release anything.
```

## Limits

- **Re-grading re-scores recorded runs; it does not re-run the agent** or show what a new model would do.
- **The cap covers only calls through replaybench's `fetch`**, for OpenAI Responses and Anthropic Messages, without
  streaming.
- **TypeScript only, Node 22 or later, and not on npm yet.** Install it from a clone ([Using it](#using-it));
  [all limits](#limits-in-full) are below.

## Go deeper

- [The library's five guarantees](#five-guarantees), and how each works; the [design notes](docs/design.md) define
  every term.
- [The fault demonstrations](#against-a-minimal-baseline) and [the real run](#one-real-run-an-integration-check) in
  full, with [its journal](results/README.md).
- [Using it](#using-it), [where it came from](#where-it-came-from-and-how-it-was-built), and the
  [changelog](CHANGELOG.md).

---

## Full documentation

The sections below are the reference: the examples, how each safeguard works, the demonstrations and the paid run in
full, how to use the library, and its complete limits.

## Running the examples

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

These are conditional on the [trust assumptions and limits](#limits-in-full) below.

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

The figure at the [top of this page](#replaybench) sums up the five faults, and the one under
[What we found](#what-we-found) shows what the crash safeguard costs.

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

## Limits in full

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
- **Extracted on Dec 9, 2026**, from the Serendai harness at commit `7465f11` (Nov 20, 2026). This repository's history starts at the extraction.
- The OpenAI Responses adapter is the one that harness's paid benchmark ran through.
- The example's town is a trimmed version of that harness's worlds.
- The Anthropic adapter and the Claude arm are new here. Their tests send the official SDK's own requests through the boundary, against scripted answers.

The rules are the author's, set for that benchmark:
- no paid run without a cap given for one frozen set;
- criteria pinned before the runs they judge;
- nothing counted that the world didn't record;
- doubt never resolved in a candidate's favor.

AI coding agents implemented the author's rules. Other models reviewed the code, and their
findings supplied the following regression cases. The decision command and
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
