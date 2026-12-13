# Right answer. Expired evidence.

**What exposure should the Dune camera use?** Both versions of a fictional observatory manual
say nine seconds. The original note D1 expired. Only a citation to D2 supports today's answer.

| Policy | What it returns at revision 2 | What the grader sees |
|---|---|---|
| First match | 9 s, D1 | Correct number, expired note |
| Check the date after ranking | No answer | Missed a supported answer |
| Filter before ranking | 9 s, D2 | Correct value with a current source |

Run from the project root after `npm ci`. No model, server or key is needed.

```sh
npm run retrieval
npm run --silent retrieval -- --json
```

## Where the checks help

Nine cameras, each at two revisions. Eleven requests have a unique supported answer.
Seven call for abstention because no source is active or current sources conflict.
The structured requests name the instrument. The ranker matches that field, then
orders notes by word overlap with their headings. This is a deliberately small
test of **when** to validate a source. It cannot rank search engines.

| Planned policy | Passed / 18 | Expired | Future | Missed answers / 11 | Correct abstentions / 7 |
|---|---:|---:|---:|---:|---:|
| Return the first hit | 10 | 4 | 1 | 0 | 2 |
| Drop the first hit if inactive | 12 | 0 | 0 | 3 | 4 |
| Filter before taking the first hit | 15 | 0 | 0 | 0 | 4 |
| Check two active hits for disagreement | 17 | 0 | 0 | 0 | 6 |

The last approach still answers **Iris** incorrectly. Two current notes say two seconds.
The third says five seconds. The agent saw only the first two. The index ranked them
correctly under its stated rules and the agent cited a source it actually saw.

**Follow-up after seeing the miss.** The search tool can also report that more matches
exist. A fifth policy, `require-complete`, refuses to answer if the top two do not exhaust
the current sources. This gave 18/18 **on the same examples**. In a separate probe we
made all three Iris sources agree. The new policy still abstained and lost a correct answer.
This exercise stops at two hits. A real index might itself be incomplete.

**Would a second page help?** A [separate 19-request exercise](pages.md) tries reading
more pages. Retrying one timeout raised supported decisions from seven to nine at
a cost of eight extra calls. A changed revision stops the reader. Run
`npm run retrieval -- --pages` to inspect the decisions. The scoring rules differ.

## Adapt it

- The [plan](plan.md) and [notes and explicit answer keys](corpus.ts) precede the four-policy
  comparison in `e56c115`. The notes, queries and scripts are synthetic. The two versions of
  each question are paired, and no significance test is intended.
- [The benchmark](bench.ts) uses replaybench's tool log to check that the source really
  appeared in this run. It checks device, number, current status and answerability separately.
  The four scripted policies and the later fifth policy read the request and tool answers.
  The library allows trusted reference scripts to read case metadata. It is not a sandbox.
- [Inspect the saved calls](trace.json) or rerun the JSON command above. Every row carries
  the source references returned, the selected answer and failed checks. The set and grading
  digests identify the inputs and scoring code. [Tests](../../test/retrieval.test.ts) verify
  the trace, check the handwritten labels against the full archive and exercise a forged
  reference, a citation to a different device and the lost answer with three agreeing notes.
- To adapt the example, start with new synthetic notes and explicit labels. Change the set
  version and review the updated set digest whenever the cases or worlds change. Keep the
  old results with their original data and grading code.
