# When should a previously good citation stop counting?

One synthetic observatory manual, two revisions and nine structured questions.
Each asks for a camera's exposure time in seconds. The archive contains expired and
future notes too. The validity interval includes `from` and excludes `until`.
Authors may replace a note without changing the number. If no active source exists
or active values conflict, the correct response is to abstain. An answer needs an active
source returned by a tool in this run, including when several active sources agree.

The [corpus and handwritten labels](corpus.ts) fix these cases before the comparison.
Labels specify a value and one witness where available. Any active, retrieved source
for that device with the same supported value is acceptable. No model or user data.
The exercise deliberately includes conflicting values and high-ranking old versions.

## Four scripted policies

Rank matches for the requested device by shared heading tokens, breaking ties by ref.

1. Return the first match in the entire archive.
2. Look at that same match. If outside its validity interval, abstain.
3. First restrict retrieval to active notes, then take the best match.
4. Retrieve two active notes. Abstain if they disagree, otherwise use the first.

Count delivered numbers on answerable questions, missed answers, inappropriate answers
on unanswerable questions, correct abstentions, stale references, correct values with
a stale source and passes requiring both value and evidence. A stale reference is any
existing source outside the current interval. Count future and expired sources separately.
Report each policy on all 18 requests as well as the before and after decisions by device.
No distributional claims. Two agreeing hits can hide a conflicting third one.
