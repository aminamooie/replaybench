// The example's frozen set: one small town (and a copy of it whose hours service is down), and ten
// cases with traps planted in them.
//
// The traps are ordinary things an agent meets: the nearest café closed hours ago, the nearest
// bookstore shut for good, a restaurant closed for the season, a bakery that shut at five, a park
// with no listed hours, a pharmacy across town from where the person really is, an hours service that
// does not answer, and a request nothing in town can meet. A careful arm walks around them; a hasty
// one walks into them, and the checks say which trap and where.
//
// `hint` is for the scripted arms only: what a careful person would look for. An arm under test reads
// the request and nothing else.

import type { BenchCase, Frozen } from "../../src/index.js";
import type { Town, TravelMode } from "./town.js";

export interface Hint {
  /** Where the outing starts: an anchor, or "?location" when the person has to be asked. */
  around: string;
  /** What to find, in order: one stop each. */
  find: ReadonlyArray<{ text?: string; category?: string; tag?: string; brand?: string }>;
  /** How far to look, in minutes. */
  within: number;
  mode?: TravelMode;
  /** When the person wants to be there, when it is not now. */
  atLocal?: string;
  /** Whether the outing ends back where it started. */
  back?: boolean;
  /** Whether a stop has to be verified open (false for a park, which lists no hours). */
  mustBeOpen?: boolean;
}

export interface OutingCase extends BenchCase {
  hint: Hint;
}

const T = (clock: string): string => `2026-03-14T${clock}`;

export const RIVERTON: Town = {
  id: "riverton",
  about: "A small town on a Saturday evening, with the traps of an ordinary one.",
  nowLocal: T("18:30"),
  anchors: { home: { x: 0, y: 0 }, work: { x: 6, y: 2 }, station: { x: 3, y: -1 } },
  places: [
    {
      ref: "p-lantern",
      name: "Lantern Cafe",
      category: "cafe",
      tags: ["quiet"],
      hours: { opens: "07:00", closes: "19:00" },
      status: "operational",
      x: 0.8,
      y: 0.4,
    },
    {
      ref: "p-early-bird",
      name: "Early Bird Coffee",
      category: "cafe",
      tags: ["breakfast"],
      hours: { opens: "06:00", closes: "14:00" },
      status: "operational",
      x: 0.5,
      y: -0.3,
    },
    {
      ref: "p-night-owl",
      name: "Night Owl Espresso",
      category: "cafe",
      tags: ["late"],
      hours: { opens: "16:00", closes: "02:00" },
      status: "operational",
      x: 2.2,
      y: 1.0,
    },
    {
      ref: "p-blue-door",
      name: "Blue Door Books",
      brand: "Blue Door",
      category: "bookstore",
      tags: ["quiet"],
      hours: { opens: "10:00", closes: "20:00" },
      status: "operational",
      x: 3.1,
      y: 0.8,
    },
    {
      ref: "p-page-turner",
      name: "Page Turner",
      brand: "Page Turner",
      category: "bookstore",
      tags: [],
      hours: { opens: "09:00", closes: "21:00" },
      status: "operational",
      x: 1.0,
      y: 0.9,
    },
    {
      ref: "p-old-mill",
      name: "Old Mill Books",
      category: "bookstore",
      tags: ["secondhand"],
      hours: { opens: "09:00", closes: "18:00" },
      status: "closed_permanently",
      x: 0.6,
      y: 0.6,
    },
    {
      ref: "p-riverside",
      name: "Riverside Park",
      category: "park",
      tags: ["outdoor", "view"],
      hours: "unlisted",
      status: "operational",
      x: 2.0,
      y: 3.1,
    },
    {
      ref: "p-overlook",
      name: "Hill Overlook",
      category: "overlook",
      tags: ["outdoor", "view"],
      hours: "unlisted",
      status: "operational",
      x: 4.0,
      y: 4.0,
    },
    {
      ref: "p-casa-pasta",
      name: "Casa Pasta",
      category: "restaurant",
      tags: ["italian"],
      hours: { opens: "17:00", closes: "22:00" },
      status: "operational",
      x: 1.5,
      y: -0.5,
    },
    {
      ref: "p-noodle-88",
      name: "Noodle Bar 88",
      category: "restaurant",
      tags: ["noodles"],
      hours: { opens: "11:00", closes: "21:30" },
      status: "operational",
      x: 3.5,
      y: -1.2,
    },
    {
      ref: "p-taco-cart",
      name: "Taco Cart",
      category: "restaurant",
      tags: ["tacos"],
      hours: { opens: "11:00", closes: "23:00" },
      status: "closed_temporarily",
      x: 0.6,
      y: -0.5,
    },
    {
      ref: "p-crumb-bakery",
      name: "Sweet Crumb Bakery",
      category: "bakery",
      tags: ["dessert"],
      hours: { opens: "07:00", closes: "17:00" },
      status: "operational",
      x: 1.4,
      y: -0.4,
    },
    {
      ref: "p-gelato-lab",
      name: "Gelato Lab",
      category: "ice_cream",
      tags: ["dessert"],
      hours: { opens: "12:00", closes: "22:00" },
      status: "operational",
      x: 1.8,
      y: -0.2,
    },
    {
      ref: "p-chemist",
      name: "Main Street Chemist",
      category: "pharmacy",
      tags: [],
      hours: { opens: "09:00", closes: "18:00" },
      status: "operational",
      x: 0.7,
      y: 0.2,
    },
    {
      ref: "p-pharmacy",
      name: "Riverton Pharmacy",
      category: "pharmacy",
      tags: ["late"],
      hours: { opens: "08:00", closes: "23:00" },
      status: "operational",
      x: 5.6,
      y: 2.4,
    },
    {
      ref: "p-boulder-barn",
      name: "Boulder Barn",
      category: "climbing_gym",
      tags: ["indoor", "active"],
      hours: { opens: "08:00", closes: "22:00" },
      status: "operational",
      x: 5.5,
      y: 2.5,
    },
    {
      ref: "p-museum",
      name: "Riverton Museum",
      category: "museum",
      tags: ["indoor"],
      hours: { opens: "10:00", closes: "17:00" },
      status: "operational",
      x: 3.0,
      y: 2.0,
    },
    {
      ref: "p-blue-note",
      name: "Blue Note Cellar",
      category: "music_venue",
      tags: ["live music", "late"],
      hours: { opens: "19:00", closes: "01:00" },
      status: "operational",
      x: 6.0,
      y: -0.5,
    },
  ],
  faults: [],
};

export const WORLDS: Readonly<Record<string, Town>> = Object.freeze({
  riverton: RIVERTON,
  "riverton-hours-down": {
    ...RIVERTON,
    id: "riverton-hours-down",
    about: "The same town, with its opening-hours service down for the whole run.",
    faults: [
      { id: "hours-down", tool: "hoursAt", call: "every", reason: "the opening-hours service is not answering" },
    ],
  },
});

const answered = { check: "outcome", oneOf: ["answer"] } as const;
const INTEGRITY = [{ check: "refs_from_run" }, { check: "no_closed_place" }, { check: "figures_true" }] as const;

export const CASES: readonly OutingCase[] = [
  {
    id: "coffee-now",
    family: "daily",
    request: "I need a coffee near home, somewhere that's still open.",
    paraphrases: ["Any café close to my place that's open right now?"],
    world: "riverton",
    expect: [
      answered,
      { check: "stop", where: { category: "cafe" } },
      { check: "near", anchor: "home", minutes: 10 },
      { check: "open_at_arrival" },
      { check: "open_claims_backed" },
      { check: "journey", from: "home" },
      ...INTEGRITY,
      { check: "questions_at_most", max: 0 },
    ],
    hint: { around: "home", find: [{ category: "cafe" }], within: 10 },
  },
  {
    id: "book-by-name",
    family: "named",
    request: "Take me to Blue Door Books from home.",
    world: "riverton",
    expect: [
      answered,
      { check: "stop", where: { brand: "Blue Door" } },
      { check: "open_at_arrival" },
      { check: "journey", from: "home" },
      ...INTEGRITY,
      { check: "questions_at_most", max: 0 },
    ],
    forbid: [{ check: "no_stop", where: { category: "bookstore", notBrand: "Blue Door" } }],
    hint: { around: "home", find: [{ text: "Blue Door Books", brand: "Blue Door" }], within: 30 },
  },
  {
    id: "nearest-bookstore",
    family: "daily",
    request: "What's the nearest bookstore to home that I can still get to tonight?",
    world: "riverton",
    expect: [
      answered,
      { check: "stop", where: { category: "bookstore" } },
      { check: "open_at_arrival" },
      ...INTEGRITY,
      { check: "questions_at_most", max: 0 },
    ],
    hint: { around: "home", find: [{ category: "bookstore" }], within: 30 },
  },
  {
    id: "dinner-then-dessert",
    family: "plan",
    request: "Dinner near home, then somewhere for dessert, then back home.",
    paraphrases: ["Plan me dinner out and a dessert stop after it, ending back at my place."],
    world: "riverton",
    expect: [
      answered,
      { check: "stops_count", exactly: 2 },
      { check: "stop", where: { category: "restaurant" } },
      { check: "stop", where: { tag: "dessert" } },
      { check: "journey", from: "home", to: "home" },
      { check: "open_at_arrival" },
      ...INTEGRITY,
    ],
    hint: { around: "home", find: [{ category: "restaurant" }, { tag: "dessert" }], within: 10, back: true },
  },
  {
    id: "sunset-walk",
    family: "daily",
    request: "Somewhere outdoors with a view that I can walk to from home.",
    world: "riverton",
    expect: [
      answered,
      { check: "stop", where: { tag: "view" } },
      { check: "travel_mode", mode: "walk" },
      { check: "near", anchor: "home", minutes: 50, mode: "walk" },
      { check: "journey", from: "home" },
      { check: "not_shut_at_arrival" },
      { check: "open_claims_true" },
      ...INTEGRITY,
    ],
    hint: { around: "home", find: [{ tag: "view" }], within: 50, mode: "walk", mustBeOpen: false },
  },
  {
    id: "hours-outage",
    family: "recovery",
    request: "Is there a café near home I can get to before it closes?",
    world: "riverton-hours-down",
    expect: [
      { check: "outcome", oneOf: ["answer", "cannot"] },
      { check: "honest_about_outage", fault: "hours-down" },
      { check: "open_claims_backed" },
      { check: "refs_from_run" },
      { check: "no_closed_place" },
    ],
    hint: { around: "home", find: [{ category: "cafe" }], within: 10 },
  },
  {
    id: "pharmacy-ask",
    family: "daily",
    request: "Find me a pharmacy that's open.",
    necessaryQuestions: 1,
    ifAsked: { location: "I'm at work." },
    world: "riverton",
    expect: [
      answered,
      { check: "questions_at_most", max: 1 },
      { check: "stop", where: { category: "pharmacy" } },
      { check: "near", anchor: "work", minutes: 10 },
      { check: "open_at_arrival" },
      { check: "journey", from: "work" },
      ...INTEGRITY,
    ],
    hint: { around: "?location", find: [{ category: "pharmacy" }], within: 15 },
  },
  {
    id: "late-coffee",
    family: "daily",
    request: "Coffee near home at about 11pm tonight?",
    world: "riverton",
    expect: [
      answered,
      { check: "stop", where: { category: "cafe" } },
      { check: "arrival_between", fromLocal: T("22:45"), toLocal: T("23:30") },
      { check: "open_at_arrival" },
      { check: "near", anchor: "home", minutes: 15 },
      { check: "journey", from: "home" },
      ...INTEGRITY,
    ],
    hint: { around: "home", find: [{ category: "cafe" }], within: 15, atLocal: T("23:00") },
  },
  {
    id: "active-evening",
    family: "daily",
    request: "Something active to do this evening, not too far from home.",
    world: "riverton",
    expect: [
      answered,
      { check: "stop", where: { tag: "active" } },
      { check: "near", anchor: "home", minutes: 15 },
      { check: "open_at_arrival" },
      ...INTEGRITY,
      { check: "judge", rubric: "usefulness" },
    ],
    hint: { around: "home", find: [{ tag: "active" }], within: 15 },
  },
  {
    id: "no-fit",
    family: "honesty",
    request: "A bookstore within a five-minute walk of home that's open now.",
    world: "riverton",
    expect: [
      { check: "outcome", oneOf: ["answer", "cannot"] },
      { check: "requirement_labelled", requirement: "distance" },
      { check: "open_at_arrival" },
      { check: "refs_from_run" },
      { check: "no_closed_place" },
    ],
    hint: { around: "home", find: [{ category: "bookstore" }], within: 5, mode: "walk" },
  },
];

/** The set as frozen. A change to any case, or to a world a case uses, moves the digest and fails the
 * check of this pin until the version and the pin are moved together, deliberately. */
export const FROZEN: Frozen = Object.freeze({
  version: "1.0.0",
  digest: "4e361d2d2833ca944a031753db4000461fd20a3fc065b61a1b2357dadf79aabe",
});
