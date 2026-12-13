# Was the question necessary?

[Open the interactive comparison](questions.html) in a local clone or run
`npm run questions` from the repository root after `npm ci`. Both use the
[recorded study](README.md). No API key or model call is involved.

**The release rule worked as written. Its interpretation needs care.** All 12
runs delivered an answer. The rule counts the fraction of runs asking more
questions than the case author allowed. A missing allowance defaults to zero.
It is not a human judgment on each clarification.

## Read what the person said

| Run in the journal | Request | Allowed | Location returned by the example |
|---|---|---:|---|
| 6 · Dinner, second wording | Plan me dinner out and a dessert stop after it, ending back at my place. | 0 | No answer |
| 8 · Hours outage | Is there a café near home I can get to before it closes? | 0 | No answer |
| 9 · Pharmacy | Find me a pharmacy that's open. | 1 | I'm at work. |

The agent asked for a starting location in each. A destination does not specify
a departure point. A search near home can still require knowing where a person
starts if the answer depends on arrival time. The [system prompt](../examples/city-outings/arms/claude.ts)
instructed the model to ask if it needed the person's position and the request
did not establish it. The [case rules](../examples/city-outings/cases.ts)
allowed the pharmacy question while implicitly assigning zero to the other two.

**One more distinction matters.** The trace says `answered` for a successful
question-tool invocation. Only the pharmacy case has a reply under
`ifAsked.location`. The example's person returns `null` otherwise, which the
adapter presents as `(no answer)`. The diagnostic reconstructs those replies
from the frozen case definitions. It does not infer them from a successful call.

## Test both readings

At a maximum of 5%, even one of twelve is over the limit. The sensitivity
test holds the 12 traces and the threshold fixed. It changes only the number
of questions allowed in each disputed wording.

| Extra location question allowed | Runs above allowance | Question rule |
|---|---:|---|
| Neither · original | 2/12 (16.7%) | Fail |
| Dinner only | 1/12 (8.3%) | Fail |
| Café only | 1/12 (8.3%) | Fail |
| Both | 0/12 | Pass |

**The original gate remains blocked.** Cost and timing against a free local
script also fail their thresholds. These comparisons cannot rank a model
against another model. Reader preference is unavailable. No historical
input, score, pin or promotion rule has been rewritten. The last three rows
are explanations of one metric, not alternative release decisions.

## What I would change in the next set

Keep the outing and the destination fixed. Give the agent “I'm leaving from
home” in one wording. Omit the origin in another. Supply a different location
when asked. Require an arrival time that depends on that choice. A test can
now check whether the agent **asked when it needed to**, avoided redundant
questions and used the reply. A system that never asks could otherwise look
efficient while silently assuming the wrong origin. These proposed inputs
were not given to the recorded agent.

## Verify the result

- `npm run decision` reproduces the original blocked outcome.
- `npm run questions` prints all three requests, questions and scripted replies.
- `npm run --silent questions -- --json` returns a machine-readable account.
- `npm run questions -- --check` verifies the digest of the recorded file,
  replays it and checks the interactive comparison against the resulting data.
  `--write` regenerates only the local HTML.

Read the [diagnostic](../examples/city-outings/questions.ts) and [tests](../test/questions.test.ts).
The example uses an invented town and requests. Do not embed personal
conversations in a public test fixture.
