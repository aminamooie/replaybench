# Should the reader spend another call?

The first two notes say **2 seconds**. A third could agree or change the answer.
After a timeout the reader has one call left. Here are four decisions from a
[separate scripted exercise](paging-plan.md) with a three-call limit.

| First page | Second call | Last call | Decision |
|---|---|---|---|
| 2 s, 2 s | Timeout | 2 s, end | Report 2 s and cite I1 |
| 2 s, 2 s | Timeout | 5 s, end | Show the conflict between I1 and I3 |
| 2 s, 2 s | Timeout | 2 s, 2 s, more | Leave open. One page is still missing. |
| 2 s, 2 s | Revision changed | Unused | Leave open. The pages belong to different manuals. |

In the first three rows, the reader retries the same page that timed out. All calls, including timeouts, count. Try it after `npm ci`.

```sh
npm run retrieval -- --pages
npm run --silent retrieval -- --pages --json
```

## Count supported decisions

The [first exercise](README.md) tested an answer and its source. Here a number
requires a complete record of the requested revision, because two agreeing notes
can hide a third. A conflict needs two disagreeing sources returned by the tool.
An empty result needs a complete search. Stopping early can be the right operational
decision. We record it as unresolved, even when abstention happens to match the key.

| Reader | Supported / 19 | Wrong | Right number, incomplete | Unresolved | Calls |
|---|---:|---:|---:|---:|---:|
| Take the first page | 3 | 8 | 8 | 0 | 19 |
| Stop if more results exist | 3 | 0 | 0 | 16 | 19 |
| Read additional pages | 7 | 0 | 0 | 12 | 37 |
| Also retry one timeout | **9** | 0 | 0 | 10 | **45** |

**The retry recovered two decisions at a cost of eight extra calls.** With
three current notes it recovered both a valid answer and a real conflict. With
five notes a single timeout left the third page unread. The retry policy's nine
supported decisions were four answers, four conflicts and one empty result.

| Service condition | Requests | Read additional pages | Also allow a retry | Calls with retry |
|---|---:|---:|---:|---:|
| Normal, including controls | 7 | 7 | 7 | 13 |
| Second call times out | 4 | 0 | 2 | 12 |
| Both later calls time out | 4 | 0 | 0 | 12 |
| Another revision appears | 4 | 0 | 0 | 8 |

## Inspect a decision

Open [the saved records](pages.json) and find `once-3-conflict` in each policy.
The first reader supplies a wrong number. The next two leave the request open.
The last reader sees I1 and I2, repeats offset 2 after a timeout, then sees I3.
The final answer identifies I1 and I3. Altering a citation, removing a page or
spending a fourth call can fail a different check.

[The code](paging.ts) runs each script in a replaybench world. It grades from
the tool's call log, with the expected decision and active source list kept
outside the decision function. [Tests](../../test/paging.test.ts) cover missing
and reordered pages, stale sources, mixed revisions, unsupported claims, an
unseen conflict and an otherwise correct fourth call.

We specified this [follow-up](paging-plan.md) in `3ac9ea7` after seeing the
Iris example. The 19 requests deliberately concentrate on incomplete evidence.
The index is synthetic, has two results per page and reports whether more exist.
If a real index omits a document or silently mixes versions, this approach can
still return an unsupported value. No language model or live search engine ran.
The scores have a different meaning from the earlier 18 requests.
