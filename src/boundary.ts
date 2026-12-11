// The boundary of a paid benchmark run.
//
// During a paid run this is the process's `fetch`: hand it to the model client (most SDKs take a
// `fetch` option) and every request the run makes goes through it, whoever made it: the arm, a
// library deep inside the product, a reader, the client retrying by itself. It refuses everything by
// default. The one thing it lets out is a model call to the one host that was named, and only in
// this order:
//
//   1. the most the call can cost is worked out: every byte of the request counted as an input token
//      at the dearest input price, plus the whole output ceiling at the dearest output price, times
//      the dearest region the price lists. A request that names no ceiling, or a higher one, is sent
//      with the run's own. That sum is the most only while tokens are all the call is billed for and
//      the request's own text is all the model reads, so a call is not sent if it asks the provider to
//      run a tool of its own, brings in input its text does not show, or asks for a tier of service
//      or a region with no price on record;
//   2. that amount is held against the cap. A call that could take the spend over the cap is not
//      sent. One that fits only once calls in flight have returned waits for them;
//   3. the call is written to the journal, with what is held for it;
//   4. it is sent, and may not be redirected anywhere else;
//   5. what it did cost is worked out from the tokens the answer reports, at the region it reports,
//      written to the journal, and replaces what was held. A call that failed in a way nobody can
//      price is counted at what was held for it, and marked. An answer that used something the prices
//      on record do not cover (a model other than the one priced, a region or a mode with no price on
//      record) is counted the same way, and stops everything: from then on the spend is only a floor.
//
// So the cap is a limit and not an estimate: what is spent and what is held never add up to more
// than it. And the journal can always say what was spent, whatever stops the process.
//
// The run's tally also keeps whether the latest call the run sent was refused by the provider (an
// error status) or never answered (nothing came back, or a 200 whose body could not be read as a JSON
// object): a stage does not count a run that ended there as the model's.
//
// A call belongs to the run that set it going, even if it is sent after that run has returned.
// Nothing here knows a secret: the request's headers are passed on untouched and never read.

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ProviderAdapter } from "./adapters.js";
import type { SpendGuard } from "./guard.js";
import { dispatchLine, JournalError, runLine, settledLine } from "./journal.js";
import {
  costNanoUsd,
  dearestFactor,
  dearestInput,
  dearestOutput,
  isSameBaseModel,
  priceFor,
  regionFactor,
  validatePrices,
  type ModelPrice,
  type PriceTable,
} from "./prices.js";

/** Tokens allowed for what a provider adds around a request that the request's bytes do not show. */
export const INPUT_MARGIN_TOKENS = 1_024;

export type RefusalReason =
  | "host_not_allowed"
  | "not_a_model_call"
  | "unreadable_request"
  | "streamed"
  | "unknown_model"
  | "unpriced_model"
  | "no_run_open"
  | "unpriced_tool"
  | "unseen_input"
  | "unpriced_tier"
  | "cap_reached"
  | "unpriced_spend"
  | "bound_exceeded";

/** A request the boundary did not send. */
export class BoundaryRefusal extends Error {
  readonly why: RefusalReason;
  constructor(why: RefusalReason, detail: string) {
    super(`The benchmark's network boundary did not send this request (${why}): ${detail}`);
    this.name = "BoundaryRefusal";
    this.why = why;
  }
}

export interface BoundaryOptions {
  /** The one host a paid run may reach. */
  host: string;
  /** How that host's model calls are read. */
  adapter: ProviderAdapter;
  /** Each model name a request may carry, and the model on the price table it is billed as (an Azure
   * deployment and its base model; or a model and itself). A request naming any other is refused. */
  models: Readonly<Record<string, string>>;
  prices: PriceTable;
  guard: SpendGuard;
  /** Writes one journal line. It has to be on disk when this returns. */
  write: (line: string) => void;
  /** What carries a request that was let out: the real fetch, or a scripted one. */
  transport: (url: string, init: RequestInit) => Promise<Response>;
  /** The most output tokens one call may produce. */
  outputCeilingTokens: number;
  clock?: () => number;
}

export interface RunTally {
  calls: number;
  costNano: number;
  /** The part of the cost that is a reservation and not a measurement. */
  uncertainNano: number;
  refusedForCap: number;
  /** Everything else that was refused, by reason (and by host, for a host that is not allowed). */
  refused: Record<string, number>;
  /** Answers the output ceiling cut short. */
  truncated: number;
  /** Calls whose answer used something the prices on record do not cover: each is counted at its
   * hold, and the spend is then only a floor. */
  unpriced: number;
  /** Calls sent and not yet settled. */
  inFlight: number;
  /** When the latest call the run sent got no answer from the model: what the provider said instead.
   * Null when that call was answered, or the run sent none. A call sent after a failed one (a client
   * trying again) clears it, and its own ending decides. */
  unanswered: Unanswered | null;
}

/** A model call the provider refused, or that nobody answered: the error status, when the provider
 * refused it (none means no readable answer came back: nothing at all, or a 200 whose body broke off or
 * is not a JSON object), and the kind of error and the message the provider or the transport gave. It is
 * kept in memory for the stage to say why it stopped, and never written to the journal. */
export interface Unanswered {
  status?: number;
  type?: string;
  message?: string;
}

/** What a provider said when it answered a call with an error status: the kind of error and its
 * message, when its body names them (`{ error: { type, message } }`, as the providers here do). */
async function failureOf(response: Response): Promise<Unanswered> {
  let said: unknown;
  try {
    said = ((await response.clone().json()) as { error?: unknown } | null)?.error;
  } catch {
    said = undefined;
  }
  const error = isObject(said) ? said : {};
  return {
    status: response.status,
    ...(typeof error.type === "string" ? { type: error.type.slice(0, 100) } : {}),
    ...(typeof error.message === "string" ? { message: error.message.slice(0, 300) } : {}),
  };
}

export interface Boundary {
  fetch: typeof fetch;
  /** What a call is held at, at the least, when it asks for the whole output ceiling: no request
   * bytes, only the input margin, on the cheapest model declared. A run with less room than this under
   * the cap cannot make one such call, so a metered stage does not start it. */
  readonly leastCallNano: number;
  /** Runs work as one run: the run is written to the journal before it starts (with what it was
   * admitted at), and every call it sets going is that run's. */
  run<T>(key: string, work: () => Promise<T>, admittedNano?: number): Promise<T>;
  tally(key: string): RunTally;
  /** Resolves once no call of the run is in flight: a run that returned with a call still out is not
   * summed up until that call has settled. */
  quiet(key: string): Promise<void>;
  /** What was refused outside any run, by reason. */
  outside(): Record<string, number>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The request's body as text, when it is text. */
async function bodyText(request: Request | null, init: RequestInit): Promise<string | undefined> {
  const body = init.body ?? undefined;
  if (typeof body === "string") return body;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return new TextDecoder().decode(body);
  if (body === undefined && request) return await request.clone().text();
  return undefined;
}

export function createBoundary(options: BoundaryOptions): Boundary {
  const { adapter } = options;
  // Settings that are not numbers would compare false against the cap, and fail open.
  if (!Number.isInteger(options.outputCeilingTokens) || options.outputCeilingTokens <= 0)
    throw new RangeError(
      `the output ceiling has to be a whole number of tokens above zero (was ${String(options.outputCeilingTokens)})`,
    );
  const declared = Object.fromEntries(
    Object.values(options.models).flatMap((model) => {
      const priced = priceFor(options.prices, model);
      return priced ? [[priced.key, priced.price]] : [];
    }),
  );
  const problems = validatePrices(declared);
  if (problems.length)
    throw new RangeError(`the prices of the declared models cannot hold a cap: ${problems.join("; ")}`);
  /** The most a call can cost: its input bytes, the margin and its output ceiling, all at the dearest rates. */
  const holdFor = (price: ModelPrice, bytes: number, outputCeiling: number): number =>
    Math.ceil(
      ((bytes + INPUT_MARGIN_TOKENS) * dearestInput(price) + outputCeiling * dearestOutput(price)) *
        dearestFactor(price),
    );
  // With no model priced, every call is refused before anything is held, so no run needs room to start.
  const holds = Object.values(declared).map((price) => holdFor(price, 0, options.outputCeilingTokens));
  const leastCallNano = holds.length ? Math.min(...holds) : 0;

  const clock = options.clock ?? (() => performance.now());
  const current = new AsyncLocalStorage<string>();
  const tallies = new Map<string, RunTally>();
  /** The latest call each run sent, by the run's key. */
  const latest = new Map<string, string>();
  const waiters = new Map<string, Array<() => void>>();
  const outside: Record<string, number> = {};
  // A call's name on the journal has to be its own for good: a later session writes to the same
  // file, and may run the same run again.
  const session = randomUUID().slice(0, 8);
  let sequence = 0;
  const tallyOf = (key: string): RunTally => {
    let tally = tallies.get(key);
    if (!tally) {
      tally = {
        calls: 0,
        costNano: 0,
        uncertainNano: 0,
        refusedForCap: 0,
        refused: {},
        truncated: 0,
        unpriced: 0,
        inFlight: 0,
        unanswered: null,
      };
      tallies.set(key, tally);
    }
    return tally;
  };
  const refuse = (why: RefusalReason, detail: string, label: string = why): never => {
    const key = current.getStore();
    if (key === undefined) outside[label] = (outside[label] ?? 0) + 1;
    else if (why === "cap_reached") tallyOf(key).refusedForCap += 1;
    else tallyOf(key).refused[label] = (tallyOf(key).refused[label] ?? 0) + 1;
    throw new BoundaryRefusal(why, detail);
  };
  /** A line that cannot be written ends everything it guards. */
  const record = (line: string): void => {
    try {
      options.write(line);
    } catch (error) {
      throw error instanceof JournalError ? error : new JournalError(error);
    }
  };

  const boundaryFetch = async (input: Parameters<typeof fetch>[0], init: RequestInit = {}): Promise<Response> => {
    // --- What may leave at all ---------------------------------------------------------------------------
    const request = input instanceof Request ? input : null;
    const address = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return refuse("host_not_allowed", "the address cannot be read", "host_not_allowed:unreadable");
    }
    if (url.protocol !== "https:" || url.host.toLowerCase() !== options.host.toLowerCase()) {
      return refuse(
        "host_not_allowed",
        `only ${options.host} may be reached during a paid run`,
        `host_not_allowed:${url.host}`,
      );
    }
    const method = (init.method ?? request?.method ?? "GET").toUpperCase();
    if (!adapter.isModelCall(url, method))
      return refuse("not_a_model_call", "only a model call of the one kind that can be metered is let out");
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse((await bodyText(request, init)) ?? "");
      if (!isObject(parsed)) throw new Error("not an object");
      body = parsed;
    } catch {
      return refuse("unreadable_request", "the request cannot be read, so it cannot be priced");
    }
    if (adapter.streamed(body))
      return refuse("streamed", "a streamed call reports its tokens too late to be held to a cap");
    const model = adapter.modelOf(body) ?? "";
    const pricedAs = Object.hasOwn(options.models, model) ? options.models[model] : undefined;
    if (!pricedAs)
      return refuse("unknown_model", "the request names a model that was not declared, so it has no known price");
    const priced = priceFor(options.prices, pricedAs);
    if (!priced) return refuse("unpriced_model", `no price is on record for ${pricedAs}`);
    const beyond = adapter.beyondItsBytes(body);
    if (beyond) return refuse(beyond.why, beyond.detail);
    const region = adapter.regionAsked?.(body) ?? null;
    if (region !== null && regionFactor(priced.price, region) === undefined)
      return refuse(
        "unpriced_tier",
        `the request keeps inference to the "${region}" region, and the price on record for ${priced.key} lists no rate for it`,
      );
    const key = current.getStore();
    if (key === undefined)
      return refuse("no_run_open", "a model call made outside any run has nothing to be charged to");

    // --- 1. The most it can cost -------------------------------------------------------------------------
    const asked = adapter.ceilingOf(body);
    const outputCeiling =
      asked === undefined ? options.outputCeilingTokens : Math.min(asked, options.outputCeilingTokens);
    const outgoing = JSON.stringify(adapter.withCeiling(body, outputCeiling));
    const reservedNano = holdFor(priced.price, Buffer.byteLength(outgoing), outputCeiling);

    // --- 2. Held against the cap -------------------------------------------------------------------------
    const signal = init.signal ?? request?.signal ?? undefined;
    const held = await options.guard.reserve(reservedNano, signal);
    if (!held.ok) {
      if (held.why === "aborted") throw signal?.reason ?? new DOMException("This operation was aborted", "AbortError");
      return refuse(held.why, "the most this call could cost does not fit under what is left of the cap");
    }

    // --- 3. Written before it is sent --------------------------------------------------------------------
    const id = `${session}-${++sequence}`;
    try {
      record(dispatchLine({ id, key, model, pricedAs: priced.key, reservedNano }));
    } catch (error) {
      // Not written, so not sent: an unwritten call would be a spend nobody recorded.
      options.guard.settleCall(reservedNano, 0);
      throw error;
    }

    // --- 4. Sent, and 5. settled ---------------------------------------------------------------------------
    const tally = tallyOf(key);
    tally.calls += 1;
    tally.inFlight += 1;
    // The run's latest call from now on: whatever happened to an earlier one, this one's ending decides.
    latest.set(key, id);
    tally.unanswered = null;
    /** Kept when this is still the run's latest call, before the call is settled: a stage that waits for
     * the run to go quiet reads the tally as soon as the last call settles. */
    const unanswered = (failure: Unanswered): void => {
      if (latest.get(key) === id) tally.unanswered = failure;
    };
    const started = clock();
    const reasoning = body.reasoning;
    const outputConfig = body.output_config;
    const effortValue = isObject(reasoning)
      ? reasoning.effort
      : isObject(outputConfig)
        ? outputConfig.effort
        : undefined;
    const effort = typeof effortValue === "string" ? { effort: effortValue } : {};
    const settle = (costNano: number, evidence: Record<string, unknown>, uncertain?: string): void => {
      tally.costNano += costNano;
      if (uncertain) tally.uncertainNano += costNano;
      try {
        record(
          settledLine({
            id,
            costNano,
            latencyMs: Math.max(0, Math.round(clock() - started)),
            ...effort,
            ...evidence,
            ...(uncertain ? { uncertain } : {}),
          }),
        );
      } finally {
        // If this line cannot be written the journal still holds the call at its reservation.
        options.guard.settleCall(reservedNano, costNano);
        tally.inFlight -= 1;
        if (tally.inFlight === 0) for (const wake of waiters.get(key)?.splice(0) ?? []) wake();
      }
    };

    let response: Response;
    try {
      // A redirect would carry the call to a host nobody checked.
      response = await options.transport(url.href, {
        ...init,
        method,
        redirect: "error",
        ...(init.headers === undefined && request ? { headers: request.headers } : {}),
        ...(signal ? { signal } : {}),
        body: outgoing,
      });
    } catch (error) {
      unanswered({ message: (error instanceof Error ? error.message : String(error)).slice(0, 300) });
      settle(reservedNano, {}, "the call failed before any answer came back, so nobody knows whether it was billed");
      throw error;
    }
    if (!response.ok) unanswered(await failureOf(response));
    if (adapter.notRun.has(response.status)) {
      settle(0, { status: response.status });
      return response;
    }
    let answer: Record<string, unknown> | null = null;
    if (response.ok) {
      try {
        const read: unknown = await response.clone().json();
        if (!isObject(read)) throw new Error("not a JSON object");
        answer = read;
      } catch (error) {
        // An OK status, then no answer: a body that broke off (a dropped connection), or one that is not the
        // provider's JSON. Nothing the model said came back.
        const why = (error instanceof Error ? error.message : String(error)).slice(0, 200);
        unanswered({ message: `a ${response.status} whose body could not be read: ${why}` });
      }
    }
    const usage = answer ? adapter.usageOf(answer) : null;
    if (!response.ok || !answer || !usage) {
      settle(
        reservedNano,
        { status: response.status },
        response.ok ? "the answer did not say what it used" : "the call failed on the provider's side and may have run",
      );
      return response;
    }
    const truncated = adapter.truncated(answer);
    if (truncated) tally.truncated += 1;
    const reportedModel = adapter.reportedModel(answer);
    // An answer from a model other than the one asked for and priced is not priced by this table.
    const substituted =
      reportedModel !== undefined && reportedModel !== model && !isSameBaseModel(reportedModel, priced.key)
        ? `an answer from ${reportedModel}, which is not the model priced (${priced.key})`
        : undefined;
    const evidence = {
      status: response.status,
      ...(reportedModel !== undefined ? { reportedModel } : {}),
      inputTokens: usage.inputTotal,
      cachedInputTokens: usage.inputCacheRead,
      ...(usage.inputCacheWrite ? { cacheWriteTokens: usage.inputCacheWrite } : {}),
      outputTokens: usage.outputTotal,
      ...(usage.reasoning !== undefined ? { reasoningTokens: usage.reasoning } : {}),
      ...(usage.region !== undefined ? { region: usage.region } : {}),
      ...(truncated ? { truncated: true } : {}),
    };
    // Settled at the region the answer reports, or, when the request asked for one, at the dearer of the
    // two: an answer that leaves out the region it was asked to run in is not taken for the standard rate.
    const reported = regionFactor(priced.price, usage.region);
    const askedFor = region === null ? undefined : regionFactor(priced.price, region);
    const factor =
      reported === undefined ? undefined : askedFor === undefined ? reported : Math.max(reported, askedFor);
    const unpriceable =
      usage.unpriceable ??
      substituted ??
      (factor === undefined
        ? `inference kept to the "${String(usage.region)}" region, which the price on record for ${priced.key} lists no rate for`
        : undefined);
    if (unpriceable || factor === undefined) {
      // Counted at the most that was held for it; and since a price of its own may be more than that,
      // nothing more is sent until it is priced.
      tally.unpriced += 1;
      settle(reservedNano, { ...evidence, unpriced: true }, `the answer used ${unpriceable}`);
      options.guard.halt("unpriced_spend");
    } else {
      settle(Math.ceil(costNanoUsd(priced.price, usage) * factor), evidence);
    }
    return response;
  };

  return {
    fetch: boundaryFetch as typeof fetch,
    leastCallNano,
    run: async (key, work, admittedNano = 0) => {
      // Named on the journal before anything of it happens: a run that started is never taken for one that did not.
      record(runLine(key, { metered: true, admittedNano }));
      return current.run(key, work);
    },
    tally: (key) => {
      const tally = tallyOf(key);
      return {
        ...tally,
        refused: { ...tally.refused },
        unanswered: tally.unanswered ? { ...tally.unanswered } : null,
      };
    },
    quiet: (key) =>
      tallyOf(key).inFlight === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            waiters.set(key, [...(waiters.get(key) ?? []), resolve]);
          }),
    outside: () => ({ ...outside }),
  };
}
