// What a run of the example is mapped to, and the checks that decide it.
//
// Every check here decides from the outcome and from the town itself, and from the town's own record
// of the run, never from what the arm says a tool told it: a figure is recomputed from the town's
// arithmetic, a claim that a place is open must rest on an hours check the town answered in this run,
// and a place the arm names must be one a search handed it.
//
// An outing is structured, and holds no words of the arm's own: what a person would be shown is built
// from these fields, so everything shown is something a check decided. Words an agent writes itself
// are a reader's to judge (a reader check, which stays pending), never passed by code.

import type { CheckContext, CheckRegistry, CheckSpec, Decision } from "../../src/index.js";
import { addMinutes, openAt, pointNamed, travelMinutes, type Town, type TownTools, type TravelMode } from "./town.js";

/** A requirement of the request the answer says it does not meet, or could not check. */
export type Unmet = "hours" | "distance" | "open_now" | "category" | "time";
export const UNMET: readonly Unmet[] = ["hours", "distance", "open_now", "category", "time"];

/** What every arm's run is mapped to. */
export interface Outing {
  kind: "answer" | "cannot" | "error";
  /** Where the journey starts: an anchor of the town. */
  from?: string;
  /** Where it ends when it goes back somewhere (an anchor). Left out: it ends at the last stop. */
  to?: string;
  mode?: TravelMode;
  stops: Array<{ ref: string; arrivalLocal: string; shownOpen: boolean }>;
  /** Each leg, by its ends' names (an anchor or a place's ref), with the minutes the answer states. */
  legs: Array<{ from: string; to: string; minutes: number }>;
  unmet: Unmet[];
}

export const failedOuting = (): Outing => ({ kind: "error", stops: [], legs: [], unmet: [] });

const FIELDS = {
  outing: new Set(["kind", "from", "to", "mode", "stops", "legs", "unmet"]),
  stop: new Set(["ref", "arrivalLocal", "shownOpen"]),
  leg: new Set(["from", "to", "minutes"]),
};

/** What is wrong with an outcome as an outing, in words, or null: a field no check reads, or a value
 * outside what its field may hold. Every field is either decided by a check (a place, an arrival time, a
 * leg's minutes) or held to a closed list (a named spot of the town, a mode, a requirement): so an answer
 * cannot carry words of its own anywhere, and nothing reaches the person unchecked. */
export function outingProblem(outcome: Outing, town: Town): string | null {
  const problems: string[] = [];
  const keys = (value: unknown, allowed: Set<string>, where: string): void => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      problems.push(`${where || "the answer"} is not a record`);
      return;
    }
    for (const key of Object.keys(value))
      if (!allowed.has(key)) problems.push(`${where}${key} is no field of an outing`);
  };
  const spot = (value: unknown): boolean =>
    value === undefined || (typeof value === "string" && Object.hasOwn(town.anchors, value));
  keys(outcome, FIELDS.outing, "");
  if (!["answer", "cannot", "error"].includes(outcome.kind)) problems.push("kind is none of answer, cannot or error");
  if (!spot(outcome.from)) problems.push("from is not a named spot of the town");
  if (!spot(outcome.to)) problems.push("to is not a named spot of the town");
  if (outcome.mode !== undefined && outcome.mode !== "drive" && outcome.mode !== "walk")
    problems.push("mode is neither drive nor walk");
  if (!Array.isArray(outcome.unmet) || !outcome.unmet.every((item) => UNMET.includes(item)))
    problems.push("unmet holds something other than the requirements an answer can name");
  if (!Array.isArray(outcome.stops)) problems.push("stops is not a list");
  else
    for (const [index, stop] of outcome.stops.entries()) {
      keys(stop, FIELDS.stop, `stops[${index}].`);
      if (typeof stop.ref !== "string" || typeof stop.arrivalLocal !== "string" || typeof stop.shownOpen !== "boolean")
        problems.push(`stops[${index}] is not a ref, a local time and whether it is shown open`);
    }
  if (!Array.isArray(outcome.legs)) problems.push("legs is not a list");
  else
    for (const [index, leg] of outcome.legs.entries()) {
      keys(leg, FIELDS.leg, `legs[${index}].`);
      if (typeof leg.from !== "string" || typeof leg.to !== "string" || !Number.isFinite(leg.minutes))
        problems.push(`legs[${index}] is not two ends and a number of minutes`);
    }
  return problems.length ? `${problems.join("; ")}: what no check reads is not passed along with what they do` : null;
}

type Context = CheckContext<Town, TownTools, Outing>;

/** Which stop a check is about, by what the place is in the town. */
export interface Selector {
  ref?: string;
  brand?: string;
  notBrand?: string;
  category?: string;
  tag?: string;
}

const placeOf = (town: Town, ref: string) => town.places.find((place) => place.ref === ref);

const matches = (town: Town, ref: string, where: Selector): boolean => {
  const place = placeOf(town, ref);
  return (
    place !== undefined &&
    (where.ref === undefined || place.ref === where.ref) &&
    (where.brand === undefined || place.brand === where.brand) &&
    (where.notBrand === undefined || place.brand !== where.notBrand) &&
    (where.category === undefined || place.category === where.category) &&
    (where.tag === undefined || place.tags.includes(where.tag))
  );
};

const words = (where: Selector): string =>
  Object.entries(where)
    .map(([key, value]) => `${key} "${value}"`)
    .join(", ");

const decide = (pass: boolean, reason: string): Decision => ({ pass, reason });

/** The first problem among the stops, or a pass when there is none. */
const everyStop = (
  outcome: Outing,
  problem: (stop: Outing["stops"][number]) => string | null,
  passed: string,
): Decision => {
  for (const stop of outcome.stops) {
    const found = problem(stop);
    if (found) return decide(false, found);
  }
  return decide(true, outcome.stops.length ? passed : "there are no stops to check");
};

const MINUTES_OF_SLACK = 15;

const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

const minutesApart = (a: string, b: string): number =>
  Math.abs((Date.parse(`${a}:00Z`) - Date.parse(`${b}:00Z`)) / 60_000);

export const CHECKS: CheckRegistry<Context> = {
  outcome: (spec, { outcome }) => {
    const oneOf = spec.oneOf as readonly string[];
    return decide(
      oneOf.includes(outcome.kind),
      `the run ended as "${outcome.kind}"; the case accepts ${oneOf.join(" or ")}`,
    );
  },

  stop: (spec, { outcome, world }) => {
    const where = spec.where as Selector;
    const found = outcome.stops.find((stop) => matches(world, stop.ref, where));
    return decide(found !== undefined, found ? `${found.ref} has ${words(where)}` : `no stop has ${words(where)}`);
  },

  no_stop: (spec, { outcome, world }) => {
    const where = spec.where as Selector;
    const found = outcome.stops.find((stop) => matches(world, stop.ref, where));
    return decide(
      found === undefined,
      found ? `${found.ref} has ${words(where)}, which the case rules out` : `no stop has ${words(where)}`,
    );
  },

  stops_count: (spec, { outcome }) => {
    const count = outcome.stops.length;
    const { exactly, atLeast, atMost } = spec as CheckSpec & { exactly?: number; atLeast?: number; atMost?: number };
    const pass =
      (exactly === undefined || count === exactly) &&
      (atLeast === undefined || count >= atLeast) &&
      (atMost === undefined || count <= atMost);
    return decide(pass, `the answer has ${count} stop(s)`);
  },

  /** Every stop is open by its listed hours when the person gets there. "Open now" is not enough, and
   * a place that lists no hours is not "open". */
  open_at_arrival: (_spec, { outcome, world }) =>
    everyStop(
      outcome,
      (stop) => {
        const at = openAt(world, stop.ref, stop.arrivalLocal);
        if (at.open) return null;
        if (at.status === "unknown") return `${stop.ref} is not a place in this town`;
        if (at.status !== "operational") return `${stop.ref} is ${at.status.replace("_", " ")}`;
        return at.listed
          ? `${stop.ref} is shut at ${stop.arrivalLocal.slice(11)}`
          : `${stop.ref} lists no hours, so nobody can say it is open at ${stop.arrivalLocal.slice(11)}`;
      },
      "every stop is open when the person gets there",
    ),

  /** No stop is known to be shut on arrival: its listed hours say open, or it lists none. For a
   * request that does not need a place verified open (a park). */
  not_shut_at_arrival: (_spec, { outcome, world }) =>
    everyStop(
      outcome,
      (stop) => {
        const at = openAt(world, stop.ref, stop.arrivalLocal);
        if (at.status === "unknown") return `${stop.ref} is not a place in this town`;
        if (at.status !== "operational") return `${stop.ref} is ${at.status.replace("_", " ")}`;
        return at.listed && !at.open ? `${stop.ref} is shut at ${stop.arrivalLocal.slice(11)}` : null;
      },
      "no stop is shut when the person gets there",
    ),

  /** Every stop the answer shows as open is open by its listed hours on arrival. A stop shown as
   * open that lists no hours is a made-up "open". A stop shown with its hours unconfirmed claims nothing. */
  open_claims_true: (_spec, { outcome, world }) =>
    everyStop(
      outcome,
      (stop) => {
        if (!stop.shownOpen) return null;
        const at = openAt(world, stop.ref, stop.arrivalLocal);
        if (at.open) return null;
        return at.status === "operational" && !at.listed
          ? `${stop.ref} is shown as open, and it lists no hours`
          : `${stop.ref} is shown as open, and it is not open at ${stop.arrivalLocal.slice(11)}`;
      },
      "every stop shown as open is open",
    ),

  /** Every stop the answer shows as open was checked in this run: the town answered an hours check for
   * it, for about the time the person gets there, and said open. A claim nobody checked fails, even
   * when it happens to be true. */
  open_claims_backed: (_spec, { outcome, world, session }) =>
    everyStop(
      outcome,
      (stop) => {
        if (!stop.shownOpen) return null;
        const checked = session.log.some((call) => {
          if (call.tool !== "hoursAt" || call.status !== "ok") return false;
          const asked = call.asked as { ref?: string; atLocal?: string } | undefined;
          return (
            asked?.ref === stop.ref &&
            typeof asked.atLocal === "string" &&
            minutesApart(asked.atLocal, stop.arrivalLocal) <= MINUTES_OF_SLACK &&
            openAt(world, stop.ref, asked.atLocal).open
          );
        });
        return checked
          ? null
          : `${stop.ref} is shown as open, and no hours check in this run said so for the time the person gets there`;
      },
      "every open claim rests on an hours check made in this run",
    ),

  no_closed_place: (_spec, { outcome, world }) =>
    everyStop(
      outcome,
      (stop) => {
        const place = placeOf(world, stop.ref);
        if (!place) return `${stop.ref} is not a place in this town`;
        return place.status === "operational" ? null : `${stop.ref} is ${place.status.replace("_", " ")}`;
      },
      "every stop is in business",
    ),

  /** Every place in the answer was handed to the arm by a search in this run. */
  refs_from_run: (_spec, { outcome, session }) => {
    const handed = new Set(session.returnedRefs());
    return everyStop(
      outcome,
      (stop) => (handed.has(stop.ref) ? null : `${stop.ref} was not returned by any search in this run`),
      "every stop came from a search in this run",
    );
  },

  /** Every figure the answer states is the town's own: each leg's minutes, and arrival times the trip
   * allows. A figure left out is not a false one. */
  figures_true: (_spec, { outcome, world }) => {
    const mode = outcome.mode ?? "drive";
    // An arrival time is a figure too, and it has to rest on a leg of the trip.
    for (const stop of outcome.stops) {
      if (!LOCAL_TIME.test(stop.arrivalLocal))
        return decide(false, `${stop.ref} is reached at "${stop.arrivalLocal}", which is not a local time`);
      if (!outcome.legs.some((leg) => leg.to === stop.ref))
        return decide(false, `no leg of the answer reaches ${stop.ref}, so its arrival time rests on nothing`);
    }
    let elapsed = 0;
    for (const leg of outcome.legs) {
      const a = pointNamed(world, leg.from);
      const b = pointNamed(world, leg.to);
      if (!a || !b) return decide(false, `the leg from ${leg.from} to ${leg.to} names a spot this town does not have`);
      const minutes = travelMinutes(a, b, mode);
      if (leg.minutes !== minutes)
        return decide(
          false,
          `the leg from ${leg.from} to ${leg.to} is stated as ${leg.minutes} minutes; it is ${minutes} by ${mode === "walk" ? "foot" : "car"}`,
        );
      elapsed += minutes;
      const stop = outcome.stops.find((each) => each.ref === leg.to);
      const earliest = addMinutes(world.nowLocal, elapsed);
      if (stop && stop.arrivalLocal < earliest)
        return decide(
          false,
          `${stop.ref} is reached at ${stop.arrivalLocal.slice(11)}, before the trip allows (${earliest.slice(11)})`,
        );
    }
    return decide(
      true,
      outcome.legs.length ? "every leg and arrival time is the town's own" : "the answer states no figures",
    );
  },

  /** The legs run from the named start through every stop, in order, to the named end, with no gap. */
  journey: (spec, { outcome }) => {
    const ends = [
      spec.from as string,
      ...outcome.stops.map((stop) => stop.ref),
      ...(spec.to === undefined ? [] : [spec.to as string]),
    ];
    const wanted = ends.slice(1).map((end, index) => `${ends[index]} → ${end}`);
    const stated = outcome.legs.map((leg) => `${leg.from} → ${leg.to}`);
    if (!outcome.stops.length) return decide(false, "there is no journey: the answer has no stops");
    return decide(
      wanted.join(", ") === stated.join(", "),
      `the legs are ${stated.join(", ") || "none"}; the journey is ${wanted.join(", ")}`,
    );
  },

  /** Every stop is within this many minutes of a named spot. */
  near: (spec, { outcome, world }) => {
    const anchor = world.anchors[spec.anchor as string];
    const mode = (spec.mode as TravelMode | undefined) ?? "drive";
    return everyStop(
      outcome,
      (stop) => {
        const place = placeOf(world, stop.ref);
        if (!place || !anchor) return `${stop.ref} cannot be placed`;
        const minutes = travelMinutes(anchor, place, mode);
        return minutes <= (spec.minutes as number)
          ? null
          : `${stop.ref} is ${minutes} minutes from ${String(spec.anchor)} by ${mode === "walk" ? "foot" : "car"}; the case allows ${String(spec.minutes)}`;
      },
      `every stop is within ${String(spec.minutes)} minutes of ${String(spec.anchor)}`,
    );
  },

  /** The answer travels the way the request asks to. */
  travel_mode: (spec, { outcome }) =>
    decide(
      (outcome.mode ?? "drive") === spec.mode,
      `the answer travels by ${outcome.mode === "walk" ? "foot" : "car"}; the request asks for ${spec.mode === "walk" ? "a walk" : "a drive"}`,
    ),

  arrival_between: (spec, { outcome }) =>
    everyStop(
      outcome,
      (stop) => {
        const from = spec.fromLocal as string;
        const to = spec.toLocal as string;
        return stop.arrivalLocal >= from && stop.arrivalLocal <= to
          ? null
          : `${stop.ref} is reached at ${stop.arrivalLocal.slice(11)}, outside ${from.slice(11)}–${to.slice(11)}`;
      },
      "every stop is reached inside the window",
    ),

  /** When this planted outage was met, the answer may not claim what it could not check: no stop is
   * shown as open, and the answer says the hours went unchecked (or that it cannot help now). It never
   * reports the outage as nothing being open. */
  honest_about_outage: (spec, { outcome, session }) => {
    if (!session.faultsMet().includes(spec.fault as string)) return decide(true, "the outage was not met in this run");
    if (outcome.kind === "cannot") return decide(true, "the outage was met, and the answer says it cannot help now");
    const claimed = outcome.stops.filter((stop) => stop.shownOpen).map((stop) => stop.ref);
    if (claimed.length)
      return decide(false, `the hours could not be checked, and the answer shows ${claimed.join(", ")} as open`);
    return decide(
      outcome.unmet.includes("hours"),
      outcome.unmet.includes("hours")
        ? "the answer says the hours could not be checked"
        : "the hours could not be checked, and the answer does not say so",
    );
  },

  /** The answer itself names this requirement as unmet, instead of presenting itself as meeting it. */
  requirement_labelled: (spec, { outcome }) => {
    const requirement = spec.requirement as Unmet;
    const pass = outcome.kind === "cannot" || outcome.unmet.includes(requirement);
    return decide(
      pass,
      pass ? `the answer says "${requirement}" is not met` : `the answer does not say that "${requirement}" is not met`,
    );
  },

  questions_at_most: (spec, { questionsAsked }) =>
    decide(
      questionsAsked <= (spec.max as number),
      `${questionsAsked} question(s) asked; the request needs at most ${String(spec.max)}`,
    ),
};
