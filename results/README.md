# Results

[Inspect the three questions](questions.md) · [Change the allowances offline](questions.html)

## `smoke-claude-opus-5-5-medium-2026-12-10.jsonl`

A smoke run: one pass of Claude Opus 5.5 over the example's frozen set, to show the whole machinery on a real model.
This is the journal the run wrote, byte for byte.

Beside it, `smoke-claude-opus-5-5-medium-2026-12-10.console.txt` holds what the command printed. The script that
started it added a first line (the start time and the commit) and two last lines (the exit code and the end time). The
time, the cap and the commit below come from that log; the journal records none of them.

- **Made:** Dec 10, 2026, 05:51–05:53 UTC, with commit `6dcc5d1`.
- **Set:** `1.0.0:4e361d2d2833`: twelve runs, one for each wording of each case.
- **Arm:** `claude-opus-5-5` at medium effort, through the Anthropic API. Its settings: an output ceiling of 8,192 tokens
  and at most 12 model calls a run.
- **Graded by:** code `5d0fcd8b0065` (replaybench 0.1.0). The arm's code is `b099a6d0afd9`.
- **Cap:** $5.
- **Spent:** $0.7732, over 54 model calls.
  - 139,284 input tokens, none read from a cache, and 10,803 output tokens, at $4 and $20 per million.
  - Every call was answered on the first try and settled at what it used. None was left counted at its worst case,
    and none was cut short or refused.

## What a journal holds

- **The header:** the set, the code, the settings and the prices.
- **For each run:** a line naming it before it starts.
- **For each model call:**
  - a line holding its worst case before it is sent;
  - a line settling what it cost: tokens, latency, effort, and the model that answered.
- **Each run's result:**
  - the outcome;
  - the arguments of every tool call the model made, a question it asked the person included;
  - the world's own record of those calls;
  - the record as graded at the time.

It keeps no prompt, no thinking, and no request or account identifiers.

## Checking it, free

```bash
npm run example -- --regrade results/smoke-claude-opus-5-5-medium-2026-12-10.jsonl
```

`npm test` grades it again too. It fails if the README's table, its spend or its cap stop matching this journal.
