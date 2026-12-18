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

### Before release: timing coverage

The gate withholds both latency comparisons when any shared case and wording lacks a usable
timing ratio. Previously, a zero baseline median could silently exclude that case. This change
does not alter the recorded journal, the criteria or the per-run grades.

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

### Before release: the first real run

- **Claude Opus 5.5 made every run of the example** at medium effort, under a $5 cap, on Dec 10, 2026, with commit
  `6dcc5d1`. It delivered all twelve, for $0.7732 over 54 calls.
  - Its journal is in `results/`.
  - The README's table, spend and cap are tested against that journal, after its runs are graded again.
- **The README's cap is now $2**, set from that run.
- **A saved login that had expired would have failed every run.** It was found before the run was paid for.
  - The SDK renews a login through the client's own `fetch`. In a paid run that is the boundary, which lets only model
    calls out.
  - The example now checks its credentials with a free request before anything is held. That renews such a login.
  - A refusal an SDK wraps in an error of its own is still the boundary's stop, not the model's failure.
- **A review of these changes found five more defects. All are fixed:**
  - **The credentials check could reach a host the run may not.** Set to another base URL, it sent the credentials
    there. It is now held to the run's host, over HTTPS, and never redirected (`credentials.ts`).
  - **The README checks could be fooled three ways:**
    - by a correct table hidden in a comment beside a wrong one a reader sees;
    - by a cost not worked out again from its tokens;
    - by one run swapped for another repeat of a wording already made.

    Each is now checked, and a test feeds the checks each counterexample.
  - **A refusal wrapped more than eight errors deep** was taken for the model's failure.
- **A confirming review closed four of those five, and found seven more ways around the checks. All are fixed:**
  - a second table with the arm's name set in bold;
  - an indented second paid command;
  - records whose cost the journal's reading made up for;
  - token counts that could not be;
  - the prices the results page states;
  - a console log that ended before it started, failed, or gave another total;
  - a timing pause that failed a true table.

  An error whose `cause` a getter makes up as it is read is no longer followed, so the walk always ends.

### Before release: what an audit of the paid command, and a review of its fix, found

- **A provider's failure was filed as the model's.** Rehearsed with a key that was not one, the paid command filed
  every run as a finished failure (`arm_threw`), and a second start made none of them again. An exhausted credit, a
  rate limit or an outage would have counted against the model the same way.
  - A run whose latest model call the provider refused (an error status) or never answered is now on file as
    incomplete (`call_failed:<status>`, or `call_failed:no_answer`), stopped by the provider. So is a run that ended
    on a call the boundary refused (`refused:<why>`), such as a login renewed mid-stage.
  - The stage stops there, and started again it makes that run again from its start. What its calls cost stays
    counted.
  - A call the client tried again, and was answered, is not a failure. An arm that throws on its own is still the
    model's failure.
  - The boundary's tally keeps the latest call's failure (`unanswered`) for the stop message only. Nothing the
    provider said is written to the journal: an incomplete result names only the status.
- **An answer that broke off after a 200 was still filed as the model's.** A review of the fix sent two such answers
  in a row through the Claude arm and the SDK. The SDK tried once more and gave up, the run was filed as `arm_threw`,
  and the stage went on.
  - A 200 whose body can't be read as a JSON object (it broke off, or it isn't the provider's JSON) is now no answer:
    the run is incomplete (`call_failed:no_answer`), and the stage stops.
  - An answer read whole that doesn't say what it used is still an answer, counted at its hold.
  - A request the API rejects because of the run itself (a 400 when the conversation has grown too long, say) is
    filed as incomplete too, and stops the stage at that run each time. The README now lists it under Limits.
- **The credentials check says a refused key was refused**, not that the credentials could not be checked.

### Before release: the guarantees beside a deliberately minimal baseline

- **`npm run faults`** (`examples/plain-harness`) puts the same scripted agents, under the same faults, through a
  deliberately minimal baseline and through replaybench:
  - right answers the agent never checked;
  - a check loosened between a baseline's runs and a candidate's;
  - a process killed with SIGKILL in the middle of a paid call, then started again;
  - a provider overloaded for one run;
  - a cap that runs out.

  The README shows its table, costs included, and a test fails if the table moves. These are controlled fault
  demonstrations, not a comparison with other frameworks.
- **The paid run's verdict.** Held to the example's criteria against the free scripted reference, the run is
  BLOCKED: two of its twelve runs asked a question the request didn't need. The README says so, and calls the run an
  integration check, not a ranking of Claude.
- **Two figures,** drawn from the demonstrations' own numbers in light and dark (`npm run figures`): the faults at a
  glance, and what the guarantees cost under a cap. A test fails if they drift from a fresh run.
- **A shorter README opening.** The full table and the detailed mechanics are in expandable sections.
