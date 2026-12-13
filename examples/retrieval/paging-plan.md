# When is the next page worth reading?

This follow-up starts after [the 18 requests](README.md) and the Iris example at
`409beb4`. Two matching notes hid a conflict on a third. Requiring all matches
to fit on the first page also lost a good answer. We will leave that exercise
and its saved answers untouched. The new comparison uses deterministic tools
and trusted scripts. The inputs deliberately expose the policies' behavior.

## Nineteen requests, two notes per page

Use the same fictional exposure question. The caller needs an answer from
revision 2 of a manual. Old, future and unrelated notes are distractors.
For each of **3** and **5** current notes, use two worlds. All say 2 seconds,
or the last says 5. The handwritten rule gives 2 seconds in the former case
and requires abstention in the latter. Cross these four worlds with four conditions.

1. Every page is available at revision 2.
2. The second call times out once.
3. Both the second and third calls time out.
4. Beyond the first page the tool returns a different revision. The values may
   still agree. Discard the mismatched page.

Add three controls with normal service. Use no active note, one active note and
two disagreeing active notes. The first and last require abstention.

## Four scripts, common budget

All scripts see the same first page. At most three calls, including failures.

- **first-page** returns a value when the first page is nonempty and consistent.
- **stop-if-more** withholds when there are more results.
- **page** reads until the end or the first conflict. It withholds on failure,
  revision mismatch or a partial set at the cap.
- **retry-once** follows the same rule but may repeat one unavailable call at
  its original offset. A revision change is never a transient timeout.

Keep the chosen source, page offsets, revision, missing pages and final state
visible. Each script must use only the tool answer and request. The harness
keeps the call history. No model, network, wall clock or paid work.

## What to count

Count valid answers, observed conflicts, observed empty results, unresolved
requests and wrong commitments separately. Credit a result only if supported
by this run's observed evidence. In particular, count a withheld answer with no
observed conflict as unresolved even when the complete archive contains a conflict.
Report correct-looking numbers based on incomplete evidence separately from
incorrect commitments. Check that the chosen source appeared in the right
revision and the full page sequence for a number was observed, in order. An
observed conflict needs two different active values. An empty result needs the
complete first page. Exceeding the call cap fails the evidence check.

Compare the number of supported decisions with the number of calls made,
including failed calls. Report the rows by condition and preserve the original
exercise's different scoring rule. The examples are engineering tests, with no
claim about real answer rates or the optimal depth for a search engine.
