// npm run faults: the controlled fault demonstrations (`faults.ts`), printed as a table. Free, and
// nothing is sent anywhere.

import { renderFaults, runFaults } from "./faults.js";

console.log(
  "The same scripted agents under the same faults, through a plain harness (examples/plain-harness/plain.ts) " +
    "and through replaybench. Controlled fault demonstrations, not a comparison with other frameworks.\n",
);
console.log(renderFaults(await runFaults()));
