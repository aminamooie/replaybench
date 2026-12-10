// What a result was made by: the code that answered and graded it, and this library's version.
//
// A frozen set names the cases and worlds a result is for. It does not name the code that ran the
// tools and decided the checks, or the arm that was run: change a check and the same set gives other
// verdicts. So a bench names its code by a digest of its source files, an arm can name its own, and
// every record says which code graded it. Results graded by different code are never mixed: a
// journal written by other code is not reused, a table says when its rows were graded by more than
// one version, and the promotion gate does not compare them. Grading recorded runs with new checks is
// a step of its own (`regrade`), and every record it makes says so.

import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { digestOf } from "./stable.js";

/** This library's version. A journal records it, and results written by another version are not reused. */
export const VERSION = "0.1.0";

/** The digest of source files: each file's path, as given, and its contents with line endings made
 * "\n", in path order. Name every file whose change could change a verdict: the checks, the tools and
 * what they read, and the wiring between them. A path is relative to `root`, which may be a directory
 * or a `file:` URL (`new URL(".", import.meta.url)`). */
export function digestFiles(root: string | URL, paths: readonly string[]): string {
  if (!paths.length) throw new Error("Name at least one file: an empty list identifies no code.");
  const base = root instanceof URL ? fileURLToPath(root) : root;
  const files = [...new Set(paths)].sort().map((path) => {
    if (isAbsolute(path) || path.split(/[\\/]/).includes(".."))
      throw new Error(`"${path}" is not a path inside the root. Name each file relative to it.`);
    return [path.replaceAll("\\", "/"), readFileSync(join(base, path), "utf8").replace(/\r\n?/g, "\n")];
  });
  return digestOf({ files });
}
