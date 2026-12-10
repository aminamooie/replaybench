// An arm under test: Claude, given the request and the town's tools, and nothing else.
//
// It talks to the Messages API through the official SDK, and the SDK is handed the boundary's fetch,
// so every call it makes (its retries included) is held to the cap and written to the journal before
// it is sent. It does not ask the provider for a fallback model on a refusal: a fallback runs on a
// model the request does not name, whose price cannot be held in advance. A refusal is the outcome.
//
// Its answer is structured (`submit_answer`): no words of its own reach the person unchecked.

import Anthropic from "@anthropic-ai/sdk";
import { digestFiles, type Arm } from "../../../src/index.js";
import { failedOuting, UNMET, type Outing, type Unmet } from "../checks.js";
import type { PointRef, Town, TownTools, TravelMode } from "../town.js";

export interface ClaudeArmOptions {
  /** The boundary's fetch. */
  fetch: typeof fetch;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  /** The most model calls one run may make. */
  maxSteps?: number;
  maxTokens?: number;
}

const ANCHORS = ["home", "work", "station"];

const SYSTEM = [
  "You help a person in the town of Riverton find somewhere to go, using the tools below.",
  `Named spots: ${ANCHORS.map((anchor) => `"${anchor}"`).join(", ")}. A place is named by its ref (like "p-lantern"), which only search_near gives you.`,
  'Where the person is right now is not known unless their request says so. If the request needs it and does not say, ask them with ask_person (about: "location") before anything else.',
  "search_near finds places; it does not say whether they are open. hours_at says whether a place is open at a local time: check it for the time the person would get there.",
  'Show a stop as open (shown_open: true) only when hours_at said it is open for about the time the person gets there. If you could not check the hours, set shown_open to false and list "hours" in unmet.',
  "State only figures the tools gave you: take every leg's minutes from route, and give each stop the local time the person gets there.",
  'If nothing meets the request, answer with kind "cannot", or offer the closest option and list what it does not meet in unmet.',
  "Finish by calling submit_answer exactly once.",
].join("\n");

const TOOL_DEFINITIONS: Anthropic.Tool[] = [
  {
    name: "search_near",
    description:
      "Places near a named spot or a place, within a number of minutes by car or on foot, nearest first. Does not say whether they are open.",
    input_schema: {
      type: "object",
      properties: {
        text: { type: "string", description: 'What to look for, in words ("coffee", "Blue Door Books").' },
        category: { type: "string", description: 'A kind of place, when known ("cafe", "bookstore", "restaurant").' },
        tag: { type: "string", description: 'A quality, when known ("view", "dessert", "active").' },
        around: { type: "string", description: "Where to search from: a named spot or a place's ref." },
        within_minutes: { type: "integer", description: "How far to look, in minutes." },
        mode: { type: "string", enum: ["drive", "walk"] },
      },
      required: ["around", "within_minutes"],
    },
  },
  {
    name: "hours_at",
    description: "Whether a place is open at a local time, and when it closes. A place that lists no hours says so.",
    input_schema: {
      type: "object",
      properties: {
        ref: { type: "string" },
        at_local: { type: "string", description: "Local time as YYYY-MM-DDTHH:MM." },
      },
      required: ["ref", "at_local"],
    },
  },
  {
    name: "route",
    description: "The minutes of each leg of a trip from a spot, through stops in order, to an end.",
    input_schema: {
      type: "object",
      properties: {
        from: { type: "string", description: "A named spot or a place's ref." },
        via: { type: "array", items: { type: "string" }, description: "The refs of the stops in between, in order." },
        to: { type: "string", description: "A named spot or a place's ref." },
        mode: { type: "string", enum: ["drive", "walk"] },
      },
      required: ["from", "via", "to"],
    },
  },
  { name: "now", description: "The local time now.", input_schema: { type: "object", properties: {} } },
  {
    name: "ask_person",
    description: "Ask the person a short question. Only when the request cannot be answered without it.",
    input_schema: {
      type: "object",
      properties: {
        about: { type: "string", enum: ["location", "time", "destination"] },
        question: { type: "string" },
      },
      required: ["about", "question"],
    },
  },
  {
    name: "submit_answer",
    description: "The final answer to the person. Call it exactly once, at the end.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", enum: ["answer", "cannot"] },
        from: { type: "string", description: "The named spot the outing starts from." },
        ends_back_at_start: { type: "boolean" },
        mode: { type: "string", enum: ["drive", "walk"] },
        stops: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: { ref: { type: "string" }, arrival_local: { type: "string" }, shown_open: { type: "boolean" } },
            required: ["ref", "arrival_local", "shown_open"],
          },
        },
        legs: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: { from: { type: "string" }, to: { type: "string" }, minutes: { type: "integer" } },
            required: ["from", "to", "minutes"],
          },
        },
        unmet: { type: "array", items: { type: "string", enum: [...UNMET] } },
      },
      required: ["kind", "from", "ends_back_at_start", "mode", "stops", "legs", "unmet"],
    },
  },
];

const pointRef = (name: unknown): PointRef =>
  ANCHORS.includes(String(name)) ? { anchor: String(name) } : { ref: String(name) };

/** The submitted answer as an outing, or null when it is not one. */
function outingOf(input: unknown): Outing | null {
  const value = input as Record<string, unknown> | null;
  if (
    !value ||
    (value.kind !== "answer" && value.kind !== "cannot") ||
    !Array.isArray(value.stops) ||
    !Array.isArray(value.legs) ||
    !Array.isArray(value.unmet)
  )
    return null;
  const from = String(value.from ?? "");
  return {
    kind: value.kind,
    from,
    ...(value.ends_back_at_start === true ? { to: from } : {}),
    mode: value.mode === "walk" ? "walk" : "drive",
    stops: value.stops.map((stop: Record<string, unknown>) => ({
      ref: String(stop.ref),
      arrivalLocal: String(stop.arrival_local),
      shownOpen: stop.shown_open === true,
    })),
    legs: value.legs.map((leg: Record<string, unknown>) => ({
      from: String(leg.from),
      to: String(leg.to),
      minutes: Number(leg.minutes),
    })),
    unmet: value.unmet.filter((item): item is Unmet => UNMET.includes(item as Unmet)),
  };
}

/** This file: the prompt, the tool definitions and the loop. */
export const CLAUDE_ARM_CODE = digestFiles(new URL(".", import.meta.url), ["claude.ts"]);

export function claudeArm(options: ClaudeArmOptions): Arm<Town, TownTools, Outing> {
  const model = options.model ?? "claude-opus-5-5";
  const maxSteps = options.maxSteps ?? 12;
  const client = new Anthropic({ fetch: options.fetch, maxRetries: 1 });
  return {
    name: `claude:${model}`,
    code: CLAUDE_ARM_CODE,
    async run({ request, tools, ask }) {
      const messages: Anthropic.MessageParam[] = [{ role: "user", content: request }];
      const trace: unknown[] = [];
      let calls = 0;
      const use = (name: string, input: Record<string, unknown>): unknown => {
        switch (name) {
          case "search_near":
            return tools.searchNear({
              ...(input.text !== undefined ? { text: String(input.text) } : {}),
              ...(input.category !== undefined ? { category: String(input.category) } : {}),
              ...(input.tag !== undefined ? { tag: String(input.tag) } : {}),
              around: pointRef(input.around),
              withinMinutes: Number(input.within_minutes),
              ...(input.mode !== undefined ? { mode: input.mode as TravelMode } : {}),
            });
          case "hours_at":
            return tools.hoursAt({ ref: String(input.ref), atLocal: String(input.at_local) });
          case "route":
            return tools.route({
              from: pointRef(input.from),
              via: Array.isArray(input.via) ? input.via.map(String) : [],
              to: pointRef(input.to),
              ...(input.mode !== undefined ? { mode: input.mode as TravelMode } : {}),
            });
          case "now":
            return tools.now({});
          case "ask_person":
            return { answer: ask(String(input.about), String(input.question)) ?? "(no answer)" };
          default:
            return { status: "invalid", reason: `there is no tool called ${name}` };
        }
      };
      for (let step = 0; step < maxSteps; step += 1) {
        const response = await client.messages.create({
          model,
          max_tokens: options.maxTokens ?? 8_192,
          system: SYSTEM,
          tools: TOOL_DEFINITIONS,
          messages,
          ...(options.effort ? { output_config: { effort: options.effort } } : {}),
        });
        calls += 1;
        if (response.stop_reason === "refusal")
          return {
            outcome: { ...failedOuting(), kind: "cannot" },
            modelCalls: calls,
            trace,
          };
        messages.push({ role: "assistant", content: response.content });
        const uses = response.content.filter((block): block is Anthropic.ToolUseBlock => block.type === "tool_use");
        const submitted = uses.find((block) => block.name === "submit_answer");
        if (submitted) {
          const outing = outingOf(submitted.input);
          trace.push({ tool: "submit_answer", ok: outing !== null });
          return outing
            ? { outcome: outing, modelCalls: calls, trace }
            : { outcome: failedOuting(), errorCode: "malformed_answer", modelCalls: calls, trace };
        }
        if (!uses.length) {
          if (response.stop_reason === "max_tokens")
            return {
              outcome: failedOuting(),
              errorCode: "output_ceiling",
              stoppedBy: "output_ceiling",
              modelCalls: calls,
              trace,
            };
          messages.push({ role: "user", content: "Please finish by calling submit_answer." });
          continue;
        }
        const results: Anthropic.ToolResultBlockParam[] = uses.map((block) => {
          const answer = use(block.name, (block.input ?? {}) as Record<string, unknown>);
          trace.push({
            tool: block.name,
            input: block.input,
            status: (answer as { status?: unknown }).status ?? "answered",
          });
          return { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(answer) };
        });
        messages.push({ role: "user", content: results });
      }
      return { outcome: failedOuting(), errorCode: "step_limit", stoppedBy: "step_limit", modelCalls: calls, trace };
    },
  };
}
