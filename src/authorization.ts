// The go-ahead for a paid run.
//
// No model is paid for without one: a cap in dollars, given for one exact frozen set of cases. A
// go-ahead for another set, or another version of it, does not carry over. It is read from the
// environment of the one command that makes paid runs, so it is given deliberately, each time.

import type { Frozen } from "./manifest.js";

export const DEFAULT_CAP_VARIABLE = "REPLAYBENCH_CAP_USD";
export const DEFAULT_SET_VARIABLE = "REPLAYBENCH_SET";
/** A slip of the finger is not a go-ahead: no cap above this is accepted unless the code says so. */
export const DEFAULT_CAP_CEILING_USD = 200;

export interface AuthorizationOptions {
  capVariable?: string;
  setVariable?: string;
  /** The highest cap the code accepts, in dollars. */
  ceilingUsd?: number;
}

export type Authorization = { ok: true; capMicrousd: number } | { ok: false; reason: string };

/** The name a go-ahead gives a frozen set: its version and the first 12 characters of its digest. */
export const setName = (frozen: Frozen): string => `${frozen.version}:${frozen.digest.slice(0, 12)}`;

/** Reads the go-ahead for a paid run of this frozen set. */
export function readAuthorization(
  env: Readonly<Record<string, string | undefined>>,
  frozen: Frozen,
  options: AuthorizationOptions = {},
): Authorization {
  const capVariable = options.capVariable ?? DEFAULT_CAP_VARIABLE;
  const setVariable = options.setVariable ?? DEFAULT_SET_VARIABLE;
  const ceilingUsd = options.ceilingUsd ?? DEFAULT_CAP_CEILING_USD;
  const cap = env[capVariable]?.trim() ?? "";
  const set = env[setVariable]?.trim() ?? "";
  const wanted = setName(frozen);
  if (!cap && !set)
    return {
      ok: false,
      reason: `No paid run without a go-ahead: set ${capVariable} to the cap in dollars and ${setVariable}=${wanted}.`,
    };
  if (!set) return { ok: false, reason: `The go-ahead has to name the set it is for: ${setVariable}=${wanted}.` };
  if (set !== wanted)
    return { ok: false, reason: `The go-ahead was given for another set (${set}); this is ${wanted}.` };
  if (!/^\d+(\.\d{1,2})?$/.test(cap))
    return { ok: false, reason: `${capVariable} has to be the cap in dollars, for example 5 or 12.50.` };
  const [whole, cents = ""] = cap.split(".");
  const capMicrousd = Number(whole) * 1_000_000 + Number(cents.padEnd(2, "0")) * 10_000;
  if (capMicrousd <= 0) return { ok: false, reason: `${capVariable} has to be a cap above zero.` };
  if (capMicrousd > ceilingUsd * 1_000_000)
    return { ok: false, reason: `${capVariable} is above the ceiling written into the code (USD ${ceilingUsd}).` };
  return { ok: true, capMicrousd };
}
