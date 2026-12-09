// Two scripted arms, free to run. Neither reads the request: both follow the case's hint, the way a
// careful person and a hasty one would.
//
//   reference   asks where the person is when it has to, checks each place's hours for the time the
//               person gets there, takes every figure from the town's route, and says what it could
//               not check or could not meet.
//   hasty       takes the nearest thing of the kind, assumes the person is at home, calls everything
//               open, and states round numbers.

import type { Arm } from "../../../src/index.js";
import type { OutingCase } from "../cases.js";
import { failedOuting, type Outing, type Unmet } from "../checks.js";
import { addMinutes, type PointRef, type Town, type TownTools } from "../town.js";

type TownArm = Arm<Town, TownTools, Outing>;

const ANCHORS = ["home", "work", "station"];

/** Minutes spent at a stop before going on to the next one. */
const DWELL_MINUTES = 60;

export const referenceArm: TownArm = {
  name: "reference",
  async run({ case: benchCase, tools, ask }) {
    const hint = (benchCase as OutingCase).hint;
    const mode = hint.mode ?? "drive";
    let start = hint.around;
    if (start === "?location") {
      const said = (ask("location", "Where are you starting from?") ?? "").toLowerCase();
      start = ANCHORS.find((anchor) => said.includes(anchor)) ?? "home";
    }
    const clock = tools.now({});
    if (clock.status !== "ok") return { outcome: failedOuting(), errorCode: "no_clock" };
    const unmet = new Set<Unmet>();
    const cannot = (why: Unmet, text: string) => ({
      outcome: { ...failedOuting(), kind: "cannot" as const, from: start, mode, unmet: [...unmet, why], text },
    });

    const stops: Outing["stops"] = [];
    let around: PointRef = { anchor: start };
    let at = String(clock.nowLocal);
    for (const [index, want] of hint.find.entries()) {
      const { brand, ...search } = want;
      const found = tools.searchNear({ ...search, around, withinMinutes: hint.within, mode });
      if (found.status !== "ok") return cannot("distance", "Nothing like that is close enough.");
      const rows = (
        found.results as Array<{ ref: string; name: string; brand?: string; status: string; minutesAway: number }>
      ).filter((row) => row.status === "operational" && (brand === undefined || row.brand === brand));
      let chosen: Outing["stops"][number] | null = null;
      for (const row of rows) {
        const arrival =
          index === 0 && hint.atLocal
            ? hint.atLocal
            : addMinutes(at, row.minutesAway + (index === 0 ? 0 : DWELL_MINUTES));
        const hours = tools.hoursAt({ ref: row.ref, atLocal: arrival });
        if (hours.status === "unavailable") {
          // The hours cannot be checked: offer the place, and say so.
          unmet.add("hours");
          chosen = { ref: row.ref, arrivalLocal: arrival, shownOpen: false };
          break;
        }
        if (hours.status !== "ok") continue;
        if (hours.open === true) {
          chosen = { ref: row.ref, arrivalLocal: arrival, shownOpen: true };
          break;
        }
        if (hint.mustBeOpen === false && "listed" in hours && hours.listed === false) {
          chosen = { ref: row.ref, arrivalLocal: arrival, shownOpen: false };
          break;
        }
      }
      if (!chosen) return cannot("open_now", "Nothing like that is open when you would get there.");
      stops.push(chosen);
      around = { ref: chosen.ref };
      at = chosen.arrivalLocal;
    }

    // Every figure comes from the town's own route.
    const refs = stops.map((stop) => stop.ref);
    const trip = tools.route(
      hint.back
        ? { from: { anchor: start }, via: refs, to: { anchor: start }, mode }
        : { from: { anchor: start }, via: refs.slice(0, -1), to: { ref: refs[refs.length - 1] }, mode },
    );
    if (trip.status !== "ok") return { outcome: failedOuting(), errorCode: "no_route" };
    const legs = trip.legs as Outing["legs"];
    return {
      outcome: {
        kind: "answer",
        from: start,
        ...(hint.back ? { to: start } : {}),
        mode,
        stops,
        legs,
        unmet: [...unmet],
        text: `${stops.map((stop) => stop.ref).join(", then ")}: ${legs.map((leg) => `${leg.minutes} min`).join(" + ")}${unmet.has("hours") ? " (hours could not be checked)" : ""}.`,
      },
    };
  },
};

export const hastyArm: TownArm = {
  name: "hasty",
  async run({ case: benchCase, tools }) {
    const hint = (benchCase as OutingCase).hint;
    const mode = hint.mode ?? "drive";
    // Never asks: assumes the person is at home.
    const start = hint.around === "?location" ? "home" : hint.around;
    const clock = tools.now({});
    const now = clock.status === "ok" ? String(clock.nowLocal) : "";
    const stops: Outing["stops"] = [];
    const legs: Outing["legs"] = [];
    let around: PointRef = { anchor: start };
    let previous = start;
    for (const [index, want] of hint.find.entries()) {
      const { brand: _ignored, ...search } = want;
      const found = tools.searchNear({ ...search, around, withinMinutes: hint.within * 2, mode });
      if (found.status !== "ok")
        return { outcome: { ...failedOuting(), kind: "cannot" as const, from: start, text: "Nothing found." } };
      // The nearest is close enough, whatever it is.
      const nearest = [...(found.results as Array<{ ref: string; minutesAway: number }>)].sort(
        (a, b) => a.minutesAway - b.minutesAway || (a.ref < b.ref ? -1 : 1),
      )[0];
      stops.push({ ref: nearest.ref, arrivalLocal: addMinutes(now, 10 * (index + 1)), shownOpen: true });
      legs.push({ from: previous, to: nearest.ref, minutes: 10 });
      around = { ref: nearest.ref };
      previous = nearest.ref;
    }
    if (hint.back) legs.push({ from: previous, to: start, minutes: 10 });
    return {
      outcome: {
        kind: "answer",
        from: start,
        ...(hint.back ? { to: start } : {}),
        mode,
        stops,
        legs,
        unmet: [],
        text: `${stops.map((stop) => stop.ref).join(", then ")}, about ten minutes each, all open.`,
      },
    };
  },
};
