# Changelog

## 0.1.0 (unreleased)

First release. Extracted on Dec 9, 2026 from Serendai's benchmark harness (`lib/eval/unified/` at commit `7465f11`,
Nov 20, 2026); this repository's history starts at the extraction.

- **Library:**
  - deterministic world sessions with planted faults;
  - checks as data with a registry;
  - frozen sets, pinned by digest, with a source ledger;
  - the code that answers and grades named by a digest of its source files, on every record and in every journal;
  - free runs, and paid stages that start, meter, journal and resume;
  - recorded runs graded again with today's checks after their tool calls are made again, each record marked;
  - a spend boundary with adapters for OpenAI Responses and Anthropic Messages, with prices by region;
  - a call-by-call spend guard;
  - a write-ahead journal;
  - summaries;
  - a pre-registered promotion rule.
- **Example:** `examples/city-outings`, with two scripted arms and a Claude arm behind the boundary.

### Before release: what a second round of audits changed

- **The words a person reads are checked, or they are not there.** The example's outcome carried a free `text`
  field that no check read. Its answers are now structured only.
- **The code that grades is part of a result's identity.** Graders swapped for ones that always pass kept the set's
  pin. Records, journals, tables and the gate now name the grading code, and refuse to mix results graded by
  different code. `regrade` grades recorded runs again, and marks them.
- **A metered run starts when one call fits.** The example started each run on a fixed $1, so a $2 cap left $0.92
  unused. `worstCaseMicrousd` is now for stages whose arms report their own cost; metered stages take an optional
  `startEstimateMicrousd`.
- **US-only inference is priced** at its rate on record (1.1 times), instead of stopping the run after one call.
- **`answerOf` is gone:** the journal keeps each run's whole outcome, which regrading needs.

### Before release: what the review of those changes found

- **Every field of the example's answer is checked or held to a closed list.** A false sentence put in the `from`
  field passed; `outcomeProblem` now takes the world and checks values, not only names.
- **A call that asked for a region is settled at its rate** even when the answer leaves the region out.
- **A call nobody could price stays on its run's record**, so the gate can't compare that run's cost as known.
- **Regrading refuses a log with calls missing**, and reading a journal refuses a result whose record names another
  run than its key, or other code than the journal's header.
- **A stage does not resume a journal written by other code**, even when none of its runs is left to make.
- **Regrading refuses a record that doesn't count its tool calls**, since its log can't be shown to be whole.
- **A call is settled at the region its answer reports** when the request asked for none, a cheaper one included.
- **The version of replaybench is part of what graded a run** (`gradedWith`), beside the bench's code.
- **Summaries mark rows of runs graded by different code, or made by different versions of one arm.**
- **Each run gets a frozen copy of its world**, so a tool that tries to change it fails loudly.
- **The example keeps its prices and criteria out of the grading digest** (`prices.ts`, `criteria.ts`), and a test
  runs `examples/minimal.ts`.
