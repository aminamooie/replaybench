// Canonical JSON and its digest.
//
// Two values that hold the same data with their keys in a different order have the same text here,
// so a digest names the data and not the way it happened to be written down. JSON is all it holds:
// what JSON leaves out (a function, an undefined value) is left out of the digest too.

import { createHash } from "node:crypto";

/** The value with every object's keys in sorted order, all the way down. Arrays keep their order. */
export function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((key) => [key, stable(object[key])]),
    );
  }
  return value;
}

/** JSON with every object's keys sorted. */
export const stableJson = (value: unknown): string => JSON.stringify(stable(value));

/** The SHA-256 of a value's canonical JSON, in hex. */
export const digestOf = (value: unknown): string => createHash("sha256").update(stableJson(value)).digest("hex");

/** Whether two values hold the same data. */
export const sameData = (a: unknown, b: unknown): boolean => stableJson(a) === stableJson(b);
