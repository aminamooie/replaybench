# replaybench

**Benchmarks for LLM agents that can't fool you.**

An agent benchmark can mislead in quiet ways:
- a tool that answers differently on the second run;
- a grader that believes the agent's own account of what a tool said;
- a case set edited after the results came in;
- a cheap arm whose failures nobody charged it for;
- a paid run that went past its budget because the process died mid-call.

replaybench is a small TypeScript library of guarantees against each of these. It sits beside your eval framework, not in place of it, and has no runtime dependencies.

## Five guarantees

1. **Deterministic tool worlds.** A world is data, and its tools are pure functions of it: no clock, no randomness, no network.
   - The same calls replay to the same answers, so a difference between two arms is the arms', not the world's.
   - Faults are planted (a tool unavailable on its third call, or for the whole run), so recovery is measured, not assumed.
2. **Outcomes decided by code, from the world's own record.** Checks recompute every figure from the world and read the world's log of the run, never the agent's account of a tool call.
   - What only a reader can judge (usefulness, safety) stays pending, and a pending run is never counted as passed.
3. **Pre-registration.** A case set is frozen by a SHA-256 digest over its version, its cases and the worlds they use.
   - Results, journals and spending go-aheads all name the digest.
   - Promotion criteria are frozen the same way, before the runs they judge.
4. **A hard dollar cap that survives a crash.** During a paid run, the model client's `fetch` is a boundary that refuses everything except metered model calls to one host.
   - Each call's worst-case cost is held against the cap and written to an fsync'd journal before the call is sent.
   - Kill the process anywhere and the journal still says what was spent: at worst too much, never too little. It also says which runs must not be paid for twice.
5. **An eval gate that fails closed.** A candidate replaces a baseline only if it passes the mandatory checks on every run, delivers every required case, and clears the frozen thresholds on the same frozen run list.
   - Anything that can't be compared makes the verdict *undecided*, never *eligible*: an unpriced call, a missing blind reading, a list not run whole.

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

A careful arm and a hasty one each run every case:

```text
| Arm       | Delivered | Waiting on a reader | Faults met / recovered | Failures: model / stopped by a gate | Tool calls per run |
|-----------|-----------|---------------------|------------------------|-------------------------------------|--------------------|
| reference | 12 / 12   | 1                   | 1 / 1                  | 0 / 0                               | 4.7                |
| hasty     | 0 / 12    | 0                   | 0 / 0                  | 12 / 0                              | 2.2                |

What the hasty arm fell into, run by run:
  coffee-now#0: open_at_arrival, open_claims_backed, figures_true
  book-by-name#0: stop, open_at_arrival, no_closed_place, figures_true, FORBIDDEN no_stop
  hours-outage#0: open_claims_backed
  no-fit#0: requirement_labelled, open_at_arrival, no_closed_place
  ...

Could the hasty arm replace the reference one? BLOCKED
  mandatory failures: 12 run(s); required cases missing: hours-outage
```

(Columns trimmed here; the full table also has unneeded questions, spend per delivered answer, unpriced calls and latency.)

## A paid run, held to a cap

The example also has an arm under test: Claude, given only the request and the town's tools. It talks to the Messages API through the official Anthropic SDK, and the SDK is handed the boundary's `fetch`. Every call, including the SDK's own retries, is held to the cap and journaled before it is sent.

```bash
REPLAYBENCH_CAP_USD=2 REPLAYBENCH_SET=1.0.0:203628eff353 npm run example -- --arm claude
```

- **No go-ahead, no paid run.** It needs a cap in dollars, given for this exact frozen set.
- **Resumable.** Stop it anywhere and start it again: it resumes, never pays for a finished run twice, and leaves an interrupted one for you to decide on.
- **Your credentials.** The SDK finds them the usual way.

## Using it in your own benchmark

```ts
import {
  anthropicMessages, createBoundary, freeze, frozenRunList, judgePromotion, openJournalFile,
  readAuthorization, runArm, runStage, SpendGuard, type Bench,
} from "replaybench";

// 1. A world is data; its tools are pure functions of it.
const tools = {
  search: (world: Town, asked: { text: string }) => ({ status: "ok", results: matches(world, asked.text) }),
  hours: (world: Town, asked: { ref: string; atLocal: string }) => ({ status: "ok", open: isOpen(world, asked) }),
};

// 2. Checks are named in the cases as data, and decided by code from the run's record.
const checks = {
  refs_from_run: (_spec, { outcome, session }) => ({
    pass: outcome.stops.every((stop) => session.returnedRefs().includes(stop.ref)),
    reason: "every place came from a search in this run",
  }),
};

// 3. Freeze the set, then run free arms...
const frozen = freeze({ version: "1.0.0", cases, worlds });
const bench: Bench<Town, typeof tools, Outing> = { frozen, cases, worlds, tools, checks, failedOutcome: () => emptyOuting };
const baseline = await runArm(bench, scriptedArm);

// 4. ...and paid ones, behind the boundary.
const go = readAuthorization(process.env, frozen); // { ok: true, capMicrousd } or a reason to stop
const journal = openJournalFile(".replaybench/claude.jsonl", { set: frozen, config });
const guard = SpendGuard.resumed(go.capMicrousd, journal.state.spentNano);
const boundary = createBoundary({
  host: "api.anthropic.com", adapter: anthropicMessages, models: { [model]: model }, prices, guard,
  write: journal.write, transport: fetch, outputCeilingTokens: 8_192,
});
const client = new Anthropic({ fetch: boundary.fetch }); // every call now goes through the boundary
await runStage({ bench, rows, arms, guard, journal: journal.state, write: journal.write, boundary, worstCaseMicrousd: () => 1_000_000 });

// 5. Promote only on criteria frozen before the run.
const verdict = judgePromotion({ criteria, families, expected: frozenRunList(cases), baseline: baseline.runs, candidate });
```

[`examples/city-outings`](examples/city-outings) is the whole of this, working.

## What's inside

| Module | What it does |
|---|---|
| `world` | Sessions over a world: bound tools, planted faults, and the world's own record of each run |
| `checks` | Checks as data, decided by a registry of functions; reader checks stay pending |
| `manifest` | The frozen set, its digest and its pin; validation; a ledger of what became of every item of an earlier harness |
| `runner` | Free runs, and paid stages that admit, meter, journal and resume |
| `boundary` | The `fetch` every paid model call goes through |
| `adapters` | How each provider's calls are read: OpenAI Responses and Anthropic Messages |
| `guard` | The cap, held call by call |
| `journal` | The write-ahead record of every run and call, with one writer at a time |
| `prices` | Prices you supply, in nano-dollars per token, with optional long-prompt rates |
| `authorization` | The go-ahead for a paid run, for one frozen set |
| `report` | Summaries that cannot flatter an arm |
| `promotion` | The pre-registered rule for replacing a baseline |

[`docs/design.md`](docs/design.md) explains why each guarantee is built the way it is, and what replaybench deliberately does not do.

## Where it came from

replaybench is extracted from the benchmark harness of [Serendai](https://serendai.app). That harness decided whether one agent loop could replace three request engines.
- The OpenAI Responses adapter is the one that harness's paid benchmark ran through, on Azure.
- The example's town is a trimmed version of that harness's worlds.
- The Anthropic adapter and the Claude arm are new here. Their tests send the official SDK's own requests through the boundary, against scripted answers.

## License

MIT
