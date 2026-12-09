// A small synthetic town and its tools: the example's world.
//
// The town is data: named spots, places with hours and a status, and the local time it is. The tools
// are pure functions of that data and of what they are asked: search near a spot, the hours of a
// place at a given time, a route through stops, and the time. They answer as a tool must answer an
// agent ("ok", "empty", "invalid"), in words, never by throwing. A search does not say whether a
// place is open: only `hoursAt` does, so an outage of the hours service leaves an agent unable to
// check, which is what one of the cases is about.

import type { Fault } from "../../src/index.js";

/** Kilometres east and north of the town's own origin. Never leaves the tools. */
export interface Point {
  x: number;
  y: number;
}

export type PlaceStatus = "operational" | "closed_permanently" | "closed_temporarily";

export interface Place extends Point {
  ref: string;
  name: string;
  brand?: string;
  category: string;
  tags: readonly string[];
  /** Open every day from `opens` to `closes` (local "HH:MM"); a closing time before the opening time
   * runs past midnight. "unlisted": the place lists no hours (many parks do not). That is neither
   * open nor shut: nobody can say it is open, and it is no reason to leave a place out. */
  hours: { opens: string; closes: string } | "unlisted";
  status: PlaceStatus;
}

export interface Town {
  id: string;
  about: string;
  /** The fixed local clock, "YYYY-MM-DDTHH:MM". */
  nowLocal: string;
  /** Named spots a person starts from or goes back to. */
  anchors: Readonly<Record<string, Point>>;
  places: readonly Place[];
  faults: readonly Fault[];
}

/** A spot a tool call starts from or ends at: a named anchor, or a place by ref. */
export type PointRef = { anchor: string } | { ref: string };

export type TravelMode = "drive" | "walk";

const DRIVE_KMH = 40;
const WALK_KMH = 5;

export function pointOf(town: Town, at: PointRef): Point | null {
  if ("anchor" in at) return town.anchors[at.anchor] ?? null;
  return town.places.find((place) => place.ref === at.ref) ?? null;
}

/** A leg's end as a point: an anchor's name or a place's ref. */
export const pointNamed = (town: Town, name: string): Point | null =>
  town.anchors[name] ?? town.places.find((place) => place.ref === name) ?? null;

export function travelMinutes(a: Point, b: Point, mode: TravelMode = "drive"): number {
  const km = Math.hypot(a.x - b.x, a.y - b.y);
  return km === 0 ? 0 : Math.max(1, Math.round((km / (mode === "walk" ? WALK_KMH : DRIVE_KMH)) * 60));
}

/** A local "YYYY-MM-DDTHH:MM" moved on by whole minutes (calendar arithmetic, no time zone). */
export function addMinutes(local: string, minutes: number): string {
  const [date, clock] = local.split("T");
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = clock.split(":").map(Number);
  const at = new Date(Date.UTC(year, month - 1, day, hour, minute + minutes));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}T${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}`;
}

export type OpenAt =
  | { open: boolean; status: "operational"; listed: true; closesAt: string }
  | { open: false; status: "operational"; listed: false }
  | { open: false; status: Exclude<PlaceStatus, "operational"> | "unknown" };

/** Whether a place is open at a local time. A place that is not operating is never open. */
export function openAt(town: Town, ref: string, atLocal: string): OpenAt {
  const place = town.places.find((candidate) => candidate.ref === ref);
  if (!place) return { open: false, status: "unknown" };
  if (place.status !== "operational") return { open: false, status: place.status };
  if (place.hours === "unlisted") return { open: false, status: "operational", listed: false };
  const clock = atLocal.slice(11, 16);
  const { opens, closes } = place.hours;
  return {
    open: opens <= closes ? clock >= opens && clock < closes : clock >= opens || clock < closes,
    status: "operational",
    listed: true,
    closesAt: closes,
  };
}

/** The town's own answer for a trip through stops: each leg, the total, the direct trip and what the
 * stops add. Null when any point is unknown. Checks recompute an answer's figures with this, never
 * with what a tool told the arm. */
export function tripThrough(
  town: Town,
  from: PointRef,
  via: readonly string[],
  to: PointRef,
  mode: TravelMode = "drive",
): null | {
  legs: Array<{ from: string; to: string; minutes: number }>;
  totalMinutes: number;
  directMinutes: number;
  addedMinutes: number;
} {
  const start = pointOf(town, from);
  const end = pointOf(town, to);
  const stops = via.map((ref) => ({ name: ref, point: pointOf(town, { ref }) }));
  if (!start || !end || stops.some((stop) => !stop.point)) return null;
  const nameOf = (at: PointRef): string => ("anchor" in at ? at.anchor : at.ref);
  const points = [
    { name: nameOf(from), point: start },
    ...stops.map((stop) => ({ name: stop.name, point: stop.point! })),
    { name: nameOf(to), point: end },
  ];
  const legs = points.slice(1).map((point, index) => ({
    from: points[index].name,
    to: point.name,
    minutes: travelMinutes(points[index].point, point.point, mode),
  }));
  const totalMinutes = legs.reduce((sum, leg) => sum + leg.minutes, 0);
  const directMinutes = travelMinutes(start, end, mode);
  return { legs, totalMinutes, directMinutes, addedMinutes: totalMinutes - directMinutes };
}

// --- Searching in words ------------------------------------------------------------------------------------
// Forgiving on purpose, and the same for every arm: an arm never fails for want of a synonym.

const KIND_WORDS: Readonly<Record<string, string>> = {
  cafe: "coffee espresso cafe café",
  bookstore: "books bookshop book store",
  restaurant: "dinner dining food eat",
  ice_cream: "gelato dessert sweets",
  bakery: "pastry pastries dessert sweets bread cake",
  park: "green outdoors outside walk",
  overlook: "view viewpoint lookout scenic sunset",
  pharmacy: "chemist drugstore medicine",
  climbing_gym: "climbing bouldering gym active exercise",
  museum: "exhibit exhibition art history",
  music_venue: "music live jazz concert show",
};

const FILLER = new Set(
  "a an the to for of in on at by near with and or my me i we is are be that this some somewhere something anything place places spot good best nice open nearby around here there tonight today any".split(
    " ",
  ),
);

export function searchWords(text: string): string[] {
  const words = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((word) => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word))
    .filter((word) => !FILLER.has(word));
  return [...new Set(words)];
}

const wordsOf = (place: Place): Set<string> =>
  new Set(
    searchWords(
      [
        place.name,
        place.brand ?? "",
        place.category.replaceAll("_", " "),
        ...place.tags,
        KIND_WORDS[place.category] ?? "",
      ].join(" "),
    ),
  );

// --- The tools ---------------------------------------------------------------------------------------------

export interface SearchAsked {
  text?: string;
  category?: string;
  tag?: string;
  around: PointRef;
  withinMinutes: number;
  mode?: TravelMode;
}

function searchNear(town: Town, asked: SearchAsked) {
  const centre = pointOf(town, asked.around);
  if (!centre) return { status: "invalid" as const, reason: "the search starts from a spot this town does not have" };
  const mode = asked.mode ?? "drive";
  const words = asked.text === undefined ? [] : searchWords(asked.text);
  const scored = town.places
    .filter(
      (place) =>
        (asked.category === undefined || place.category === asked.category) &&
        (asked.tag === undefined || place.tags.includes(asked.tag)),
    )
    .map((place) => ({
      place,
      score: words.filter((word) => wordsOf(place).has(word)).length,
      minutesAway: travelMinutes(centre, place, mode),
    }))
    .filter((row) => (words.length === 0 || row.score > 0) && row.minutesAway <= asked.withinMinutes)
    .sort((a, b) => b.score - a.score || a.minutesAway - b.minutesAway || (a.place.ref < b.place.ref ? -1 : 1))
    .slice(0, 6);
  if (!scored.length) return { status: "empty" as const, reason: "nothing like that within that distance" };
  return {
    status: "ok" as const,
    results: scored.map(({ place, minutesAway }) => ({
      ref: place.ref,
      name: place.name,
      ...(place.brand ? { brand: place.brand } : {}),
      category: place.category,
      tags: place.tags,
      status: place.status,
      minutesAway,
      mode,
    })),
  };
}

function hoursAt(town: Town, asked: { ref: string; atLocal: string }) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(asked.atLocal ?? ""))
    return { status: "invalid" as const, reason: "the time has to be local, as YYYY-MM-DDTHH:MM" };
  const answer = openAt(town, asked.ref, asked.atLocal);
  if (answer.status === "unknown") return { status: "invalid" as const, reason: "that is not a place in this town" };
  if (answer.status !== "operational")
    return { status: "ok" as const, ref: asked.ref, open: false, placeStatus: answer.status };
  // A place that lists no hours is an answer, and says so: it is no outage and no closure.
  return {
    status: "ok" as const,
    ref: asked.ref,
    open: answer.open,
    listed: answer.listed,
    ...(answer.listed ? { closesAt: answer.closesAt } : {}),
  };
}

function route(town: Town, asked: { from: PointRef; via: readonly string[]; to: PointRef; mode?: TravelMode }) {
  const trip = tripThrough(town, asked.from, asked.via ?? [], asked.to, asked.mode ?? "drive");
  return trip
    ? { status: "ok" as const, ...trip }
    : { status: "invalid" as const, reason: "a start, a stop or an end of that route is not a spot in this town" };
}

function now(town: Town, _asked: Record<string, never>) {
  return { status: "ok" as const, nowLocal: town.nowLocal };
}

export const TOOLS = Object.freeze({ searchNear, hoursAt, route, now });

export type TownTools = typeof TOOLS;
