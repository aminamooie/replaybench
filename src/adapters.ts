// How one provider's model calls are read.
//
// The boundary (boundary.ts) knows nothing of any provider beyond what an adapter tells it: which
// requests are model calls, the output ceiling a request names, what in a request would be billed
// beyond its own bytes, and what an answer says it used. Two adapters come with the library:
//
//   openAIResponses     the Responses API (OpenAI, and Azure OpenAI's v1 endpoint). This is the one
//                       the harness this library was extracted from ran its paid benchmark through.
//   anthropicMessages   the Messages API (Anthropic).
//
// An adapter is conservative by design. Anything in a request that the request's own bytes do not
// bound (a tool the provider runs and bills by the use, input the provider holds and the request
// only names, a tier of service with a price of its own) makes the call refused before it is sent,
// so the cap is never left to a guess.

export type BeyondItsBytes = { why: "unpriced_tool" | "unseen_input" | "unpriced_tier"; detail: string };

export interface ReportedUsage {
  /** Every input token, cached or not. */
  inputTotal: number;
  inputCacheRead: number;
  inputCacheWrite: number;
  /** Output tokens, reasoning included. */
  outputTotal: number;
  reasoning?: number;
  /** The region the answer says inference was kept to, when it was not the provider's standard
   * routing. It is priced only when the price on record lists it (`ModelPrice.regions`). */
  region?: string;
  /** Something the answer used that the rates on record cannot price. The call is then counted at
   * the most that was held for it, and marked. */
  unpriceable?: string;
}

export interface ProviderAdapter {
  readonly name: string;
  /** Statuses with which the provider turns a request away before running it. These are not billed. */
  readonly notRun: ReadonlySet<number>;
  /** Whether a request is the one kind of model call this adapter can meter. */
  isModelCall(url: URL, method: string): boolean;
  modelOf(body: Record<string, unknown>): string | undefined;
  streamed(body: Record<string, unknown>): boolean;
  /** The output ceiling the request names, when it names one. */
  ceilingOf(body: Record<string, unknown>): number | undefined;
  /** The request with this output ceiling. */
  withCeiling(body: Record<string, unknown>, ceiling: number): Record<string, unknown>;
  /** Why the request's bytes do not bound what it will cost, or null when they do. */
  beyondItsBytes(body: Record<string, unknown>): BeyondItsBytes | null;
  /** The region the request keeps inference to, when it names one other than the provider's standard
   * routing. The boundary sends it only when the price on record lists that region. */
  regionAsked?(body: Record<string, unknown>): string | null;
  /** What the answer says it used. Null when it does not say. */
  usageOf(answer: Record<string, unknown>): ReportedUsage | null;
  /** Whether the output ceiling cut the answer short. */
  truncated(answer: Record<string, unknown>): boolean;
  reportedModel(answer: Record<string, unknown>): string | undefined;
}

const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const present = (value: unknown): boolean => value !== undefined && value !== null;

// --- OpenAI Responses ---------------------------------------------------------------------------------------

export const openAIResponses: ProviderAdapter = Object.freeze({
  name: "openai-responses",
  notRun: new Set([400, 401, 403, 404, 409, 413, 422, 429]),
  isModelCall: (url: URL, method: string) => method === "POST" && url.pathname.endsWith("/responses"),
  modelOf: (body: Record<string, unknown>) => (typeof body.model === "string" ? body.model : undefined),
  streamed: (body: Record<string, unknown>) => body.stream === true,
  ceilingOf: (body: Record<string, unknown>) => count(body.max_output_tokens),
  withCeiling: (body: Record<string, unknown>, ceiling: number) => ({ ...body, max_output_tokens: ceiling }),
  beyondItsBytes(body: Record<string, unknown>): BeyondItsBytes | null {
    // A tool the provider runs (a web search, a code run, a file search) is billed by the use, and
    // puts what it finds in front of the model as input nobody counted.
    for (const tool of Array.isArray(body.tools) ? body.tools : []) {
      const kind = isObject(tool) ? tool.type : undefined;
      if (kind !== "function")
        return {
          why: "unpriced_tool",
          detail: `the request carries a tool of type "${String(kind)}"; only the caller's own functions are known to cost nothing beyond their tokens`,
        };
    }
    // Input kept by the provider and named by an id.
    for (const field of ["previous_response_id", "conversation", "prompt"]) {
      if (present(body[field]))
        return {
          why: "unseen_input",
          detail: `the request brings in "${field}", which the provider holds and the request does not show`,
        };
    }
    // Input that is not text: a file or a picture is counted by what is in it, not by its bytes here.
    const notText = (part: unknown): string | null => {
      const kind = isObject(part) && typeof part.type === "string" ? part.type : "";
      return kind === "item_reference" || (kind.startsWith("input_") && kind !== "input_text") ? kind : null;
    };
    for (const item of Array.isArray(body.input) ? body.input : []) {
      if (!isObject(item)) continue;
      const parts = [
        item,
        ...(Array.isArray(item.content) ? item.content : []),
        ...(Array.isArray(item.output) ? item.output : []),
      ];
      const found = parts.map(notText).find((kind) => kind !== null);
      if (found)
        return {
          why: "unseen_input",
          detail: `the request carries input of type "${found}", which cannot be priced from the request's bytes`,
        };
    }
    // A tier of service with its own price is not the price on record.
    const tier = body.service_tier;
    if (present(tier) && tier !== "auto" && tier !== "default")
      return {
        why: "unpriced_tier",
        detail: `the request asks for the "${String(tier)}" tier of service, which is not the price on record`,
      };
    return null;
  },
  usageOf(answer: Record<string, unknown>): ReportedUsage | null {
    const usage = isObject(answer.usage) ? answer.usage : null;
    const input = count(usage?.input_tokens);
    const output = count(usage?.output_tokens);
    if (!usage || input === undefined || output === undefined) return null;
    const cached = Math.min(
      input,
      count(isObject(usage.input_tokens_details) ? usage.input_tokens_details.cached_tokens : undefined) ?? 0,
    );
    const reasoning = count(
      isObject(usage.output_tokens_details) ? usage.output_tokens_details.reasoning_tokens : undefined,
    );
    return {
      inputTotal: input,
      inputCacheRead: cached,
      inputCacheWrite: 0,
      outputTotal: output,
      ...(reasoning !== undefined ? { reasoning } : {}),
    };
  },
  truncated: (answer: Record<string, unknown>) =>
    isObject(answer.incomplete_details) && answer.incomplete_details.reason === "max_output_tokens",
  reportedModel: (answer: Record<string, unknown>) => (typeof answer.model === "string" ? answer.model : undefined),
});

// --- Anthropic Messages -------------------------------------------------------------------------------------

/** Content a request may carry that its bytes price: words, the caller's own tool calls and their
 * results, and the model's earlier thinking handed back. */
const TEXT_BLOCKS = new Set(["text", "tool_use", "tool_result", "thinking", "redacted_thinking"]);

/** Fields that bring in work or input the request's bytes do not show. */
const PROVIDER_SIDE: ReadonlyArray<{ field: string } & BeyondItsBytes> = [
  {
    field: "mcp_servers",
    why: "unpriced_tool",
    detail: "the request has the provider call MCP servers itself, and what they return is input nobody counted",
  },
  { field: "container", why: "unseen_input", detail: "the request runs in a container the provider holds" },
  {
    field: "thread",
    why: "unseen_input",
    detail: "the request continues a conversation the provider holds and the request does not show",
  },
  {
    field: "context_management",
    why: "unpriced_tool",
    detail:
      "the request has the provider edit or compact the conversation itself, and compaction is a model call of its own",
  },
  {
    field: "fallbacks",
    why: "unpriced_tier",
    detail: "a fallback runs on a model the request does not name, at that model's price",
  },
];

/** Every value in a request, with the path to it, for the few checks that look everywhere. */
function* walk(value: unknown, path: string): Generator<[string, Record<string, unknown>]> {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* walk(item, `${path}[${index}]`);
  } else if (isObject(value)) {
    yield [path, value];
    for (const [key, item] of Object.entries(value)) yield* walk(item, `${path}.${key}`);
  }
}

export const anthropicMessages: ProviderAdapter = Object.freeze({
  name: "anthropic-messages",
  // 529: the provider was overloaded and ran nothing.
  notRun: new Set([400, 401, 403, 404, 409, 413, 422, 429, 529]),
  isModelCall: (url: URL, method: string) => method === "POST" && url.pathname.endsWith("/v1/messages"),
  modelOf: (body: Record<string, unknown>) => (typeof body.model === "string" ? body.model : undefined),
  streamed: (body: Record<string, unknown>) => body.stream === true,
  ceilingOf: (body: Record<string, unknown>) => count(body.max_tokens),
  withCeiling: (body: Record<string, unknown>, ceiling: number) => ({ ...body, max_tokens: ceiling }),
  beyondItsBytes(body: Record<string, unknown>): BeyondItsBytes | null {
    // The caller's own tools carry no type (or "custom"). A typed tool is the provider's: a search
    // or a code run billed by the use, or a tool whose definition the provider adds unseen.
    for (const tool of Array.isArray(body.tools) ? body.tools : []) {
      const kind = isObject(tool) ? tool.type : undefined;
      if (kind !== undefined && kind !== "custom")
        return {
          why: "unpriced_tool",
          detail: `the request carries a tool of type "${String(kind)}"; only the caller's own tools are known to cost nothing beyond their tokens`,
        };
    }
    for (const entry of PROVIDER_SIDE) {
      if (present(body[entry.field])) return { why: entry.why, detail: entry.detail };
    }
    // Tiers and modes of service with a price of their own.
    const tier = body.service_tier;
    if (present(tier) && tier !== "auto" && tier !== "standard_only")
      return {
        why: "unpriced_tier",
        detail: `the request asks for the "${String(tier)}" tier of service, which is not the price on record`,
      };
    if (present(body.speed) && body.speed !== "standard")
      return {
        why: "unpriced_tier",
        detail: `the request asks for "${String(body.speed)}" speed, which has a price of its own`,
      };
    // A region the request keeps inference to is the boundary's to check against the prices (`regionAsked`).
    // A cache write that lives longer than five minutes has a price of its own.
    for (const [path, object] of walk(body, "request")) {
      const control = object.cache_control;
      if (isObject(control) && present(control.ttl) && control.ttl !== "5m")
        return {
          why: "unpriced_tier",
          detail: `${path} writes to the cache for ${String(control.ttl)}, which has a price of its own`,
        };
    }
    // Input that is not text (a picture, a document, a file) is counted by what is in it, not by its bytes here.
    const notText = (block: unknown): string | null => {
      if (typeof block === "string") return null;
      if (!isObject(block)) return "unreadable";
      const kind = typeof block.type === "string" ? block.type : "unreadable";
      if (!TEXT_BLOCKS.has(kind)) return kind;
      if (kind === "tool_result" && Array.isArray(block.content)) {
        for (const inner of block.content) {
          const innerKind = isObject(inner) && typeof inner.type === "string" ? inner.type : "unreadable";
          if (innerKind !== "text") return `${innerKind} (in a tool result)`;
        }
      }
      return null;
    };
    const blocksOf = (content: unknown): unknown[] => (Array.isArray(content) ? content : [content]);
    for (const block of blocksOf(body.system ?? [])) {
      const found = notText(block);
      if (found)
        return {
          why: "unseen_input",
          detail: `the system prompt carries input of type "${found}", which cannot be priced from the request's bytes`,
        };
    }
    for (const message of Array.isArray(body.messages) ? body.messages : []) {
      if (!isObject(message)) continue;
      for (const block of blocksOf(message.content)) {
        const found = notText(block);
        if (found)
          return {
            why: "unseen_input",
            detail: `the request carries input of type "${found}", which cannot be priced from the request's bytes`,
          };
      }
    }
    return null;
  },
  // "global" is the standard routing. Any other value keeps inference to a region, at a price of its own.
  regionAsked: (body: Record<string, unknown>) =>
    present(body.inference_geo) && body.inference_geo !== "global" ? String(body.inference_geo) : null,
  usageOf(answer: Record<string, unknown>): ReportedUsage | null {
    const usage = isObject(answer.usage) ? answer.usage : null;
    // input_tokens counts only what was neither read from nor written to the cache.
    const input = count(usage?.input_tokens);
    const output = count(usage?.output_tokens);
    if (!usage || input === undefined || output === undefined) return null;
    const written = count(usage.cache_creation_input_tokens) ?? 0;
    const read = count(usage.cache_read_input_tokens) ?? 0;
    const longWrite =
      count(isObject(usage.cache_creation) ? usage.cache_creation.ephemeral_1h_input_tokens : undefined) ?? 0;
    const providerTools = isObject(usage.server_tool_use)
      ? Object.values(usage.server_tool_use).reduce<number>((sum, value) => sum + (count(value) ?? 0), 0)
      : 0;
    const otherWork =
      Array.isArray(usage.iterations) && usage.iterations.some((step) => isObject(step) && step.type !== "message");
    // A workspace can keep inference to one region by default, whatever the request says. The answer
    // says where it ran, and the boundary prices that region or stops.
    const region =
      typeof usage.inference_geo === "string" && usage.inference_geo !== "global" && usage.inference_geo !== ""
        ? usage.inference_geo
        : null;
    const unpriceable =
      longWrite > 0
        ? "a one-hour cache write, which has a price of its own"
        : providerTools > 0
          ? "a tool the provider ran itself, billed by the use"
          : usage.speed === "fast"
            ? "fast mode, which has a price of its own"
            : otherWork
              ? "work the provider did beyond one model call (a fallback or a compaction)"
              : undefined;
    return {
      inputTotal: input + written + read,
      inputCacheRead: read,
      inputCacheWrite: written,
      outputTotal: output,
      ...(region ? { region } : {}),
      ...(unpriceable ? { unpriceable } : {}),
    };
  },
  truncated: (answer: Record<string, unknown>) => answer.stop_reason === "max_tokens",
  reportedModel: (answer: Record<string, unknown>) => (typeof answer.model === "string" ? answer.model : undefined),
});
