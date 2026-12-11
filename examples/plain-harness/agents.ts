// The agents the fault demonstrations hold the same under both harnesses. Each follows the reference
// arm's moves (examples/city-outings/arms/scripted.ts), so what it answers is known in advance.
//
//   lucky   the reference arm's own answers, with the hours taken from what it knew already (a private
//           copy of the town, which no run records) instead of from the hours tool: right answers it
//           never checked in the run.
//   agent   asks a model twice per run through the official Anthropic SDK, with one retry like the
//           example's Claude arm, then answers as the reference arm does. Its answer does not depend on
//           what the model said, so between the two harnesses only the money and the provider's
//           failures differ. Its calls go to a host that does not exist (`.invalid`): a scripted
//           provider answers them (`provider.ts`).

import Anthropic from "@anthropic-ai/sdk";
import { digestFiles, openSession, type Arm } from "../../src/index.js";
import { referenceArm } from "../city-outings/arms/scripted.js";
import { RIVERTON, WORLDS } from "../city-outings/cases.js";
import type { Outing } from "../city-outings/checks.js";
import { TOOLS, type Town, type TownTools } from "../city-outings/town.js";

type TownArm = Arm<Town, TownTools, Outing>;

/** Both agents are this file and the reference arm they follow. */
export const AGENTS_CODE = digestFiles(new URL("..", import.meta.url), [
  "plain-harness/agents.ts",
  "city-outings/arms/scripted.ts",
]);

export const luckyArm: TownArm = {
  name: "lucky",
  code: AGENTS_CODE,
  run(input) {
    const world = WORLDS[String(input.case.world)];
    const known = openSession(world, TOOLS, { faults: world.faults });
    return referenceArm.run({ ...input, tools: { ...input.tools, hoursAt: known.tools.hoursAt } });
  },
};

export const MODEL = "claude-opus-5-5";
/** No such host: every call is answered by the scripted provider, never sent anywhere. */
export const PROVIDER_HOST = "provider.invalid";
export const MAX_TOKENS = 400;
const SYSTEM = `You plan outings in the town of Riverton. Its places: ${JSON.stringify(RIVERTON.places)}`;

export function modelAgent(send: typeof fetch): TownArm {
  const client = new Anthropic({ apiKey: "scripted", baseURL: `https://${PROVIDER_HOST}`, fetch: send, maxRetries: 1 });
  return {
    name: "agent",
    code: AGENTS_CODE,
    async run(input) {
      for (const step of ["plan", "answer"]) {
        await client.messages.create({
          model: MODEL,
          max_tokens: MAX_TOKENS,
          system: SYSTEM,
          messages: [{ role: "user", content: `${input.request} (${step})` }],
        });
      }
      return { ...(await referenceArm.run(input)), modelCalls: 2 };
    },
  };
}
