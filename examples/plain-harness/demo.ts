// npm run faults: the controlled fault demonstrations (`faults.ts`), printed as a table. Free, and
// nothing is sent anywhere.
//
// npm run figures: the same demonstrations, drawn as the README's figures (`figures.ts`) and written to
// docs/figures/, light and dark. A test fails when a committed figure is not what they give now.

import { mkdirSync, writeFileSync } from "node:fs";
import { renderFaults, runFaults } from "./faults.js";
import { renderFigures } from "./figures.js";

const report = await runFaults();
if (process.argv.includes("--figures")) {
  const folder = new URL("../../docs/figures/", import.meta.url);
  mkdirSync(folder, { recursive: true });
  const figures = renderFigures(report.facts);
  for (const [name, svg] of Object.entries(figures)) writeFileSync(new URL(name, folder), svg);
  console.log(`Wrote ${Object.keys(figures).join(", ")} to docs/figures/.`);
} else {
  console.log(
    "The same scripted agents under the same faults, through a deliberately minimal baseline " +
      "(examples/plain-harness/plain.ts) and through replaybench. Controlled fault demonstrations, not a comparison " +
      "with other frameworks.\n",
  );
  console.log(renderFaults(report.rows));
}
