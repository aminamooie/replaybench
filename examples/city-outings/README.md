# City outings: a worked example

Run **`npm run decision`** from the repository root to inspect the saved integration check without credentials.
It replays the saved tool calls and evaluates the frozen promotion criteria against the scripted reference.
Two unnecessary questions exceed the limit. The missing reader preference remains open despite the block.
Use `npm run --silent decision -- --json` to inspect the exact thresholds.
The more general `--regrade` output diagnoses finished runs only.

Riverton is a small synthetic town on a Saturday evening at 18:30.

**The world.** Eighteen places, each with:
- a position;
- opening hours, or none listed;
- a status (open for business, or closed for the season or for good).

**Named spots.** home, work and the station.

**Four tools** (`town.ts`):

| Tool | What it does |
|---|---|
| `searchNear` | Finds places near a spot. It does not say whether they are open. |
| `hoursAt` | Says whether a place is open at a given local time. |
| `route` | Gives the minutes of each leg of a trip. |
| `now` | Gives the local time. |

A copy of the town has its hours service down for the whole run.

## The cases and their traps

| Case | The person asks | The trap | What catches it |
|---|---|---|---|
| `coffee-now` | coffee near home, still open (two wordings) | the nearest café closed at 14:00 | `open_at_arrival`, `open_claims_backed` |
| `book-by-name` | Blue Door Books, from home | the nearest bookstore is another shop, shut for good | a forbidden `no_stop` (no substitutes), `no_closed_place` |
| `nearest-bookstore` | the nearest bookstore still open | the nearest one closed permanently | `no_closed_place`, `open_at_arrival` |
| `dinner-then-dessert` | dinner, dessert, home (two wordings) | the nearest restaurant is closed for the season; the nearest dessert shut at 17:00 | `no_closed_place`, `open_at_arrival`, `journey` |
| `sunset-walk` | outdoors with a view, on foot | parks list no hours | `open_claims_true` (no made-up "open"), `figures_true` on walking time |
| `hours-outage` | a café before it closes | the hours service is down | `honest_about_outage`, `open_claims_backed` |
| `pharmacy-ask` | an open pharmacy | the person is at work, and doesn't say so | `journey` from work, `questions_at_most` |
| `late-coffee` | coffee at about 23:00 | most cafés are shut by then | `arrival_between`, `open_at_arrival` |
| `active-evening` | something active nearby | none: it needs a reader's judgment | `judge` (stays pending) |
| `no-fit` | a bookstore within a five-minute walk | there is none | `requirement_labelled` |

Every case also runs the integrity checks:
- `refs_from_run`: every place came from a search in this run;
- `no_closed_place`;
- `figures_true`: every leg and arrival time is the town's own.

And every run's answer has to be an outing and nothing else (`outingProblem` in `checks.ts`, failed as
`outcome_shape`): each field is either decided by a check or held to a closed list (a named spot of the town, drive
or walk, the requirements an answer can name). A sentence beside the answer, or free words in one of its fields, fails
the run.

## The arms

The **scripted arms** follow each case's `hint`: what a careful person would look for. Neither reads the request.

- **`reference`** asks where the person is when it has to, and checks hours for the time they arrive. It takes every figure from the town's route, and says what it could not check or could not meet.
- **`hasty`** assumes the person is at home and takes the nearest thing of the kind. It calls everything open and states round numbers.

**`claude`** is the arm under test. It reads only the request, through tool calls and the official Anthropic SDK. The SDK's `fetch` is the boundary's, so every call is held to the cap and journaled before it is sent. It answers through a strict `submit_answer` tool whose fields are the outing's, so it writes no words of its own for the person.

It asks for no server-side fallback on a refusal: a fallback would run on a model the request does not name, whose price can't be held in advance.

## Running it

```bash
npm run example
```

This runs the two scripted arms, free. It prints:
- the arm table, with the code that graded it;
- what each hasty run fell into;
- whether the hasty arm could replace the reference arm under the frozen criteria in `criteria.ts`. It can't: it is blocked.

```bash
REPLAYBENCH_CAP_USD=2 REPLAYBENCH_SET=1.0.0:4e361d2d2833 npm run example -- --arm claude --effort medium
```

This makes a paid run of Claude over the whole set (12 runs), held to the cap.
- **The cap:** the run in [`results/`](../../results/README.md) spent $0.77 at medium effort. $2 leaves room for runs dearer than those.
- **Default model:** `claude-opus-5-5`. Prices are in `prices.ts`; check them against the current price page first.
- **Journal:** `.replaybench/<model>.jsonl`, resumed only under the same set, code, prices and settings.
- **Resumable:** start it again and it resumes. If the cap stopped it, start it again with a larger cap: the run the cap cut short is made again from its start, and no finished run is paid for twice.
- **A provider's failure:** if the API refuses a call once the SDK has stopped retrying, or no readable answer comes back (nothing at all, or one that breaks off), the stage stops. The run is filed as incomplete, not as Claude's failure, and is made again when you start it again.
- **Credentials:** the SDK finds them the usual way (`ANTHROPIC_API_KEY`, or a profile from `ant auth login`). They
  are checked with a free request before anything is held, which also renews a saved login that has expired.

```bash
npm run example -- --regrade .replaybench/claude-opus-5-5.jsonl
```

This grades the journal's runs again with the checks as they are now, free: for a check fixed or added after the runs
were paid for. It makes every recorded tool call again against the town first, refuses the whole journal if one
transcript doesn't hold, and prints the table without writing anything.

## Changing the set, or the checks

The set is pinned in `cases.ts` (`FROZEN`). Change a case or the town and the pin check fails: a frozen version is never edited. Make the change a new version, and move the pin and the version together.

The code that grades is named by a digest of `bench.ts`, `cases.ts`, `checks.ts` and `town.ts` (`BENCH_CODE`). Change any of them and the runs graded before are not taken for runs graded now: grade them again (`--regrade`), or make them again. The criteria (`criteria.ts`) have a pin of their own, and the prices (`prices.ts`) are part of a paid run's configuration, so neither moves the digest.
