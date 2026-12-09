# Design notes

Why each part of replaybench is built the way it is. The source files say the same things at the
top of each module, closer to the code.

## Terms

| Term | Meaning |
|---|---|
| arm | The system under test (a model in its harness), or a scripted yardstick. |
| world | Data, plus tools that are pure functions of it. |
| case | A request (and other wordings of it), a world, what is expected, and what is forbidden. |
| reader check | A check only a reader can decide: a person, or a blind model judge. The built-in one is `judge`. It stays pending until read. |
| delivered | Passed every code check. A run still waiting on a reader counts as delivered, but not as passed. |
| frozen set, pin | A case set or a set of criteria, named by version and SHA-256 digest. The pin is that name, kept in code. |
| go-ahead | The operator's authorization to spend: a cap in dollars, for one frozen set. |
| held, settled | A call's worst-case cost reserved against the cap before it is sent; then what it actually cost, once it returns. |
| interrupted | A run that started and has no result on file. It is run again only by an explicit decision (an `again` line). |

## Worlds, not mocks

A benchmark that calls live tools measures the tools as much as the agent: a search that returns
something new on Tuesday, a provider that is slow at noon. A benchmark that mocks them call by call
measures the script. A **world** is between the two. It is data (places, hours, routes, whatever the
domain needs), and its tools are pure functions of that data and of what they are asked: no clock, no
randomness, no network. Any arm can ask anything, and the same calls always get the same answers.

**Tools answer, they don't throw.** A tool answers the way a tool must answer an agent: a status
(`ok`, `empty`, `invalid`, `unavailable`) and a reason in words. A tool that throws is a broken
world. The run stops with a `WorldError` instead of scoring the arm on it.

**Faults are planted.** A fault makes a named tool unavailable on its nth call, or for the whole run.
The session records which faults a run actually met, so recovery is measured on the runs that met a
fault and never assumed from the ones that didn't.

**The session keeps the world's own record.** It logs every call, what it asked, what it answered,
and which refs it handed out. The arm gets a copy of each answer; changing that copy changes neither
the world nor the record.

**The arm gets a frozen copy of its case.** Checks score against the original, so an arm can't
rewrite what it is scored on. An arm that throws fails its run, whatever its fallback outcome would
have passed.

## Checks read the record, not the agent

A check is data in the case (`{ check: "open_at_arrival" }`), so the set's digest covers what each
case expects. What a check means is a function in a registry, which decides from:
- the outcome;
- the world;
- the world's record of the run.

That last part matters most. A check of a place's opening hours recomputes them from the world. It
never trusts the hours the agent says a tool gave it, since a tool may have been made to fail. A
check that a place came from a search reads the world's log, so an agent cannot launder a made-up
place through a tool that merely echoes it back.

What only a reader can judge (usefulness, tone, whether an answer is safe to deliver) is a reader's
check. It stays **pending**, and a pending run is reported as "waiting on a reader", never as
passed. A check name nobody registered is a broken case, and fails loudly; it is never a failed run.

A case passes when every expectation holds and nothing it forbids happened. Forbidden things are
different in kind from unmet expectations, such as a substitute for a shop the person named, or a
place they ruled out. They are kept apart, so that one of them can block an arm outright.

## The frozen set

A set is frozen by the SHA-256 of its canonical JSON:
- its version;
- every case, in id order;
- every world a case uses.

A world no case uses is left out, and the key order of the JSON doesn't matter. The version is part
of the digest, so a change to the set is a new version: it changes the digest and fails the pin
until both are moved together, deliberately.

Everything downstream names the digest:
- results tables;
- the journal's header (results are reused only under the same set and configuration);
- the go-ahead to spend money (`REPLAYBENCH_SET=1.0.0:4e361d2d2833`).

When cases are carried over from older harnesses, a **source ledger** records what became of every
item those harnesses held: a case, merged into another case, background for a case, or not carried
over, with the reason beside it.

## Money

### The boundary

During a paid run, the boundary is the `fetch` of whatever calls the model. Most SDKs take a `fetch`
option; the Anthropic and OpenAI ones do. It refuses everything by default. The one thing it lets out
is a model call to the one named host, and only in this order:

1. **The most the call can cost is worked out.** Every byte of the request counts as an input token
   at the dearest input price, and the whole output ceiling counts at the dearest output price. A
   request that names no ceiling, or a higher one, is sent with the run's own.
2. **That amount is held against the cap.** A call that could take the spend over the cap is not
   sent. One that fits only once calls in flight have returned waits for them.
3. **The call is written to the journal**, with what is held for it. If the line can't be written,
   the call is not sent.
4. **It is sent.**
5. **What it did cost is worked out** from the tokens the answer reports, written to the journal,
   and replaces what was held.

So the cap is a limit and not an estimate. What is spent and what is held never add up to more than
it.

The worst case in step 1 is only the most a call can cost while its tokens are all it is billed for
and the request's own text is all the model reads. So the adapters refuse what would break that:
- a tool the provider runs and bills by the use;
- input the provider holds and the request only names (a stored response, a thread, a container, a
  file or a picture);
- a tier or speed of service with a price of its own;
- a server-side fallback to a model the request does not name;
- a cache write longer than the five-minute one;
- a streamed call, which reports its tokens too late to be held.

When a call can't be priced afterwards, it is counted at what was held for it and marked uncertain:
- it failed before any answer came back;
- or it failed on the provider's side and may have run;
- or the answer didn't say what it used.

An answer that used something the prices on record don't cover is a different case:
- a model other than the one asked for and priced;
- an Anthropic workspace that keeps inference to one region by default, whatever the request said;
- a mode with a price of its own.

That call's real price may be more than what was held for it. So it is counted at the hold, and it
stops everything: from then on the spend is only a floor, until the prices cover what was used.

A request the provider turned away before running it (a 429, or Anthropic's 529) is counted at
nothing. A call is never redirected: a redirect would carry it to a host nobody checked.

The boundary refuses settings that aren't numbers before it sends anything, along with prices that
aren't whole amounts. A comparison with something that isn't a number is false, and the cap would
fail open.

A call belongs to the run that set it going, even if it is sent after that run returns. A stage
sums up a run only once the calls the run left in flight have settled.

### The journal

One JSON line per event, fsync'd before the thing it guards happens:

| Line | What it records |
|---|---|
| `header` | The frozen set and the configuration. |
| `run` | A run is about to start: whether its calls will be metered, and the most it was admitted at. |
| `dispatch` | A call is about to be sent, with the most it can cost. |
| `settled` | That call came back: what it cost, what answered, and the tokens. |
| `result` | The run's record and its answer. A run the cap cut short is marked incomplete. |
| `reading` | What a reader found. |
| `again` | The decision to make an interrupted run again. |

Reading the file back says, whatever killed the process:
- **What was spent.** Every settled call, plus every call sent and never settled, at the most it
  could have cost.
- **What is done.** Runs with a whole result. They are never made again.
- **What was interrupted.** Runs that started and have no result. They are not made again
  automatically, because the call in flight may have been billed. Making one again is a decision,
  written as an `again` line.

A torn last line is dropped, because it guards nothing that happened. Any other unreadable line
means the spend is unknown, and nothing more runs. Each line is written whole, however many writes
the disk takes.

The journal also refuses to be trusted when:
- a run is started on top of its own result;
- a run is started again after an interruption, with no `again` line;
- a settlement names an amount that isn't one, or tries to change which run a call belongs to.

**Starting again doesn't clear a stop.** If a call cost more than was held for it, or something was
spent that no price covers, the journal says so (`stopped`), and `SpendGuard.resumed` takes the stop
with it. Spend an arm claimed beyond what crossed the wire is written into its result, so a restart
counts it too.

One process holds a journal at a time, marked by a lock file. Each process counts what is left under
the cap in its own memory, so two processes on one journal would each spend all of it. A lock left
by a dead process is taken over. A process that has lost the journal is told so at its next line:
that line is on file for the new holder, and nothing after it is written.

### Admission and the guard

A run is admitted against an assumed worst case. That is only a reason not to start a run there is
plainly no room for. The cap itself is held call by call:
- a call that cost more than was held for it is counted in full and stops everything;
- so does a call nobody could price, from an arm that reports its own cost.

## Summaries that can't flatter

- A failed run still costs what it cost, so a cheap failure makes each delivered answer dearer,
  never cheaper.
- A call with no known price is counted and said, and the spend is then a floor.
- A run a gate or bound stopped is counted under that gate, not as the model's failure.
- Recovery is measured only on runs that actually met a planted fault.
- Questions are counted by the simulated person, not by the arm, so an arm cannot under-report them.

## The eval gate

Promotion criteria are data with a digest, written before the runs they judge. While they are
"proposed", no arm is eligible.

**They are pinned like a frozen set.** `freezeCriteria` names them by version and digest. Hand that
pin to `judgePromotion`: criteria that no longer match it make no arm eligible, and every verdict
names the criteria it was judged against.

**Mandatory checks fail closed.** One failure of a mandatory check, or one forbidden thing, in one
run blocks the candidate, whatever its totals. A mandatory check still pending in either arm (an
answer nobody has read for safety) leaves the verdict undecided.

**Thresholds compare like with like.** They compare the candidate with the baseline on the frozen
run list, and both arms must have run all of it and nothing else. The thresholds:
- the delivered rate, overall and family by family;
- a floor for any family the criteria name;
- unneeded questions;
- latency on the answers both arms delivered (a fast failure is not a quick answer);
- spend per delivered answer;
- blind pairwise readings.

**Doubt is never resolved in the candidate's favor.** Cost is compared the hard way: the
candidate's ceiling against the baseline's floor, where calls nobody could price could decide it.
Blind readings must be on file for every pair both arms delivered; a count of readings cannot stand
in for the readings.

**Eligible is not promoted.** The choice stays with whoever owns the product.

## What replaybench does not do

- **It calls no model itself.** Arms do, and they are handed in.
- **It does not judge prose.** Reader checks wait on readers, and the blind pairwise readings are
  yours to run (through the boundary, so they are capped too).
- **It does not replace your eval framework.** It is the part that keeps a framework's numbers
  honest: determinism, provenance, money and the gate.
- **It does not price streamed calls,** provider-side tools, or anything a request's bytes don't
  bound. It refuses them rather than guess.
