// Model prices, in whole nano-dollars per token (1 USD = 1e9 nano-USD), keyed by model id.
//
// Prices are data the operator supplies, each with where it came from and when. This library ships
// none: a price it shipped would go stale without anyone noticing. A model with no price on record
// is unpriced. The boundary refuses its calls, and everywhere else they are counted and said, never
// given an invented amount.

export interface TokenPrices {
  /** Input that is not read from or written to a cache. */
  readonly input: number;
  readonly cachedInput: number;
  readonly cacheWrite: number;
  /** Output, reasoning included. */
  readonly output: number;
}

export interface ModelPrice extends TokenPrices {
  /** Where the figures come from (a price page, an invoice), and when they were read. */
  readonly source?: string;
  readonly asOf?: string;
  /** A dearer rate for a whole call whose input passes a size, as some providers charge for long
   * prompts. The boundary holds every call at the dearer rate, and settles a call at the rate its
   * input reached. */
  readonly above?: { readonly inputTokens: number } & TokenPrices;
}

export type PriceTable = Readonly<Record<string, ModelPrice>>;

export interface TokenUsage {
  /** Every input token, cached or not. */
  readonly inputTotal: number;
  readonly inputCacheRead: number;
  readonly inputCacheWrite: number;
  readonly outputTotal: number;
}

/** Nano-dollars per token, for a price quoted in dollars per million tokens. */
export const perMillion = (usd: number): number => Math.round(usd * 1_000);

const VERSION_SUFFIX = /^-\d{4}-\d{2}-\d{2}$/;

/** True for the exact model id, or the same id with a provider's date suffix and nothing else. */
export function isSameBaseModel(reported: string, baseModel: string): boolean {
  const id = reported.trim().toLowerCase();
  const base = baseModel.trim().toLowerCase();
  return id === base || (id.startsWith(base) && VERSION_SUFFIX.test(id.slice(base.length)));
}

/** The price on record for a model: its exact id first, then its id with a date suffix. A different
 * variant of a model ("-mini") is unpriced, never priced as its sibling, and a dated version priced on
 * its own is never priced as the undated one. */
export function priceFor(table: PriceTable, model: string | undefined): { key: string; price: ModelPrice } | undefined {
  if (!model) return undefined;
  const id = model.trim().toLowerCase();
  const keys = Object.keys(table);
  const exact = keys.find((key) => key.trim().toLowerCase() === id);
  if (exact !== undefined) return { key: exact, price: table[exact] };
  // Of several bases the id could carry a suffix of, the longest is the one meant.
  const based = keys.filter((key) => isSameBaseModel(model, key)).sort((a, b) => b.length - a.length)[0];
  return based === undefined ? undefined : { key: based, price: table[based] };
}

/** The rate a call is billed at: the dearer one when its input passed the size. */
export function rateFor(price: ModelPrice, inputTotal: number): TokenPrices {
  return price.above !== undefined && inputTotal > price.above.inputTokens ? price.above : price;
}

/** The most one token of input can cost at this price, whatever the rate and however it is cached. */
export const dearestInput = (price: ModelPrice): number =>
  Math.max(
    price.input,
    price.cachedInput,
    price.cacheWrite,
    price.above?.input ?? 0,
    price.above?.cachedInput ?? 0,
    price.above?.cacheWrite ?? 0,
  );

/** The most one token of output can cost at this price. */
export const dearestOutput = (price: ModelPrice): number => Math.max(price.output, price.above?.output ?? 0);

/** What one call cost, in whole nano-dollars. */
export function costNanoUsd(price: ModelPrice, usage: TokenUsage): number {
  const rate = rateFor(price, usage.inputTotal);
  const uncached = Math.max(0, usage.inputTotal - usage.inputCacheRead - usage.inputCacheWrite);
  return (
    uncached * rate.input +
    usage.inputCacheRead * rate.cachedInput +
    usage.inputCacheWrite * rate.cacheWrite +
    usage.outputTotal * rate.output
  );
}

/** Problems with a price table, in words. Empty when every figure is a whole number of nano-dollars,
 * none is negative, and a dearer rate is dearer. */
export function validatePrices(table: PriceTable): string[] {
  const problems: string[] = [];
  const whole = (value: unknown): boolean => typeof value === "number" && Number.isInteger(value) && value >= 0;
  for (const [model, price] of Object.entries(table)) {
    for (const field of ["input", "cachedInput", "cacheWrite", "output"] as const) {
      if (!whole(price[field]))
        problems.push(`${model}: ${field} is not a whole, non-negative number of nano-dollars per token`);
      if (price.above && !whole(price.above[field]))
        problems.push(
          `${model}: the dearer rate's ${field} is not a whole, non-negative number of nano-dollars per token`,
        );
      if (price.above && whole(price.above[field]) && price.above[field] < price[field])
        problems.push(`${model}: the dearer rate's ${field} is below the ordinary rate`);
    }
    if (price.above && !(Number.isInteger(price.above.inputTokens) && price.above.inputTokens > 0))
      problems.push(`${model}: the size above which the dearer rate applies is not a whole number of tokens`);
  }
  return problems;
}
