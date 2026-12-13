// A separate review of one recorded result. The journal, criteria, cases and verdict are read-only.
import { createHash } from "node:crypto";
import { readJournal, type ResultEntry } from "../../src/index.js";
import { CASES } from "./cases.js";
import { CRITERIA } from "./criteria.js";
import { decideJournal } from "./decision.js";

const SAMPLE_SHA = "a7c4f5a7abd36f0c6a07a79aa4f89eef6b39fe7c6b0b7573e651838cea7f390f";

function isObject(item: unknown): item is Record<string, unknown> {
  return !!item && typeof item === "object" && !Array.isArray(item);
}

/** Read only the bundled synthetic outing study. "answered" records a tool response,
 * not that the person provided the missing information. The case supplies that detail. */
export function questionRow(entry: ResultEntry) {
  const spec = CASES.find((x) => x.id === entry.caseId);
  if (!spec || !Number.isSafeInteger(entry.wording) || entry.wording < 0) throw new Error("Unknown case or wording");
  const request = [spec.request, ...(spec.paraphrases ?? [])][entry.wording];
  if (!request || !Array.isArray(entry.trace)) throw new Error("Missing wording or trace");
  const asks = entry.trace.flatMap((item) => {
    if (!isObject(item) || typeof item.tool !== "string") throw new Error("Invalid tool event");
    if (item.tool !== "ask_person") return [];
    const input = item.input;
    if (
      !isObject(input) ||
      typeof input.about !== "string" ||
      typeof input.question !== "string" ||
      !input.question.trim()
    )
      throw new Error("Question lacks text or topic");
    const answers: Readonly<Record<string, string>> = spec.ifAsked ?? {};
    return [
      {
        question: input.question,
        about: input.about,
        reply: Object.hasOwn(answers, input.about) ? answers[input.about] : null,
      },
    ];
  });
  const allowance = spec.necessaryQuestions ?? 0;
  const r = entry.record;
  if (
    r.caseId !== entry.caseId ||
    r.wording !== entry.wording ||
    asks.length !== r.questionsAsked ||
    r.necessaryQuestions !== allowance
  )
    throw new Error("Question count, case or allowance disagrees with the record");
  return {
    key: entry.key,
    caseId: entry.caseId,
    wording: entry.wording,
    request,
    asks,
    allowance,
    excess: Math.max(0, asks.length - allowance),
  };
}

type Row = ReturnType<typeof questionRow>;

/** Permit one more question in each selected run and count excess runs only.
 * This is a sensitivity calculation. It neither reruns nor promotes an arm. */
export function countQuestions(rows: readonly Row[], allowOneMore: readonly string[], limit: number) {
  if (!rows.length || !Number.isFinite(limit) || limit < 0 || limit > 1)
    throw new Error("Need recorded rows and a finite share in [0,1]");
  const ids = new Set(rows.map((row) => row.key));
  const extra = new Set(allowOneMore);
  if (ids.size !== rows.length || extra.size !== allowOneMore.length || allowOneMore.some((k) => !ids.has(k)))
    throw new Error("Unknown or duplicate run");
  let above = 0;
  for (const row of rows) {
    if (!Number.isSafeInteger(row.allowance) || row.allowance < 0) throw new Error("Invalid allowance");
    if (row.asks.length > row.allowance + Number(extra.has(row.key))) above++;
  }
  return { above, total: rows.length, share: above / rows.length, passesQuestionRule: above / rows.length <= limit };
}

/** The diagnostic contains only the prompts and selected questions in this public example. */
export async function questionStudy(journal: string) {
  const digest = createHash("sha256").update(journal).digest("hex");
  if (digest !== SAMPLE_SHA) throw new Error("Use the unmodified published outing journal");
  const replay = await decideJournal(journal);
  const parsed = readJournal(journal);
  if (!parsed.ok) throw new Error(parsed.reason);
  const rows = parsed.results.map(questionRow);
  const disputes = rows.filter((r) => r.excess > 0);
  const limit = CRITERIA.unneededQuestionRunShareAtMost;
  const frozen = countQuestions(rows, [], limit);
  if (
    replay.changed !== 0 ||
    replay.runs !== rows.length ||
    frozen.above !== replay.runsWithUnnecessaryQuestions ||
    disputes.length !== 2
  )
    throw new Error("The replay no longer describes the published result");
  const metric = replay.decision.thresholds.find((t) => t.name === "unneeded_questions");
  if (metric?.verdict !== (frozen.passesQuestionRule ? "pass" : "fail"))
    throw new Error("Frozen question threshold did not reproduce");
  const settings = [[], [disputes[0].key], [disputes[1].key], disputes.map((r) => r.key)];
  return {
    digest,
    criteriaPin: replay.criteriaPin,
    runs: rows.length,
    modelCalls: replay.modelCalls,
    delivered: replay.delivered,
    recordedGate: replay.decision.verdict,
    limit,
    rows,
    scenarios: settings.map((keys) => ({ allowOneMore: keys, ...countQuestions(rows, keys, limit) })),
  };
}

export type QuestionStudy = Awaited<ReturnType<typeof questionStudy>>;

export function describeQuestions(study: QuestionStudy): string {
  const lines = [
    `Frozen gate: ${study.recordedGate.toUpperCase()} · ${study.delivered}/${study.runs} delivered · ${study.modelCalls} recorded calls`,
  ];
  for (const row of study.rows) {
    if (!row.asks.length) continue;
    lines.push("", `${row.caseId} / wording ${row.wording} · allowance ${row.allowance}`, row.request);
    for (const ask of row.asks)
      lines.push("  Asked: " + ask.question, "  Scripted reply: " + (ask.reply ?? "(no answer)"));
  }
  lines.push("", `Question share only · limit ${study.limit * 100}%`);
  const byKey = new Map(study.rows.map((r) => [r.key, r]));
  for (const s of study.scenarios) {
    const label = s.allowOneMore.length
      ? "allow one more in " + s.allowOneMore.map((k) => byKey.get(k)?.caseId).join(" and ")
      : "original rule";
    lines.push(
      `  ${s.above}/${s.total} (${(100 * s.share).toFixed(1)}%) ${s.passesQuestionRule ? "passes" : "fails"} · ${label}`,
    );
  }
  lines.push("Diagnostic only. The original verdict and other checks are unchanged.");
  return lines.join("\n");
}

export function questionPage(study: QuestionStudy, template: string): string {
  if (template.split("<!--STUDY-->").length !== 2) throw new Error("Expected one data slot");
  return template.replace("<!--STUDY-->", () => JSON.stringify(study).replaceAll("<", "\\u003c"));
}
