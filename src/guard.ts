// The cap, held against real spend.
//
// A cap is a limit, never a target, and nothing here raises one. It is held at two levels:
//
//   admit        a run is admitted on an assumption of what it will cost: its worst case, for a run
//                whose calls are not held one by one, or an estimate, for one whose are (at the
//                least, room for one call). That is a reason not to start a run there is plainly no
//                room for, and nothing more. Nothing is held for it.
//   reserve      what makes the cap a limit: the most each model call can cost is held before the
//                call is sent (boundary.ts), and replaced by what it did cost when it returns
//                (`settleCall`). What is spent and what is held never add up to more than the cap,
//                as long as no call costs more than was held for it. One that does is counted in full
//                and stops everything.
//
// Amounts are kept in nano-dollars, and reported in whole micro-dollars rounded against the reader:
// spent and held up, room down.

const NANO_PER_MICRO = 1_000;

const dollars = (microusd: number): string => `USD ${(microusd / 1_000_000).toFixed(2)}`;

export type Admission =
  { admitted: true } | { admitted: false; reason: "cap_reached" | "unpriced_spend" | "bound_exceeded"; detail: string };

/** Whether the most a call can cost was held for it. */
export type Reservation =
  { ok: true } | { ok: false; why: "cap_reached" | "unpriced_spend" | "bound_exceeded" | "aborted" };

const STOPPED: Record<"unpriced_spend" | "bound_exceeded", string> = {
  unpriced_spend:
    "A call with no known price was made, so the spend so far is only a floor. Nothing more is run until it is priced.",
  bound_exceeded:
    "A call cost more than the most that was held for it, so the cap can no longer be promised. Nothing more is run until the bound is put right.",
};

export class SpendGuard {
  readonly #capNano: number;
  #spentNano: number;
  #heldNano = 0;
  #lastWorstCase = 0;
  #overWorstCase = 0;
  #refusedCalls = 0;
  #stopped: "unpriced_spend" | "bound_exceeded" | null = null;
  #waiting: Array<{ nano: number; settle: (answer: Reservation) => void }> = [];

  constructor(capMicrousd: number, spentAlreadyMicrousd = 0) {
    if (!Number.isFinite(capMicrousd) || capMicrousd <= 0) throw new Error("a spend guard needs a cap above zero");
    this.#capNano = Math.round(capMicrousd * NANO_PER_MICRO);
    this.#spentNano = Math.max(0, Math.round(spentAlreadyMicrousd * NANO_PER_MICRO));
  }

  /** A guard that starts from what a journal says: what was spent, counted to the last nano-dollar, and
   * whether an earlier session was stopped. A stop is not cleared by starting again: it is cleared by
   * putting right what caused it, which leaves a journal without it. */
  static resumed(
    capMicrousd: number,
    spentNano: number,
    stopped: "unpriced_spend" | "bound_exceeded" | null = null,
  ): SpendGuard {
    if (!Number.isFinite(spentNano) || spentNano < 0)
      throw new RangeError("what was spent has to be a number of nano-dollars, zero or more");
    const guard = new SpendGuard(capMicrousd);
    guard.#spentNano = Math.ceil(spentNano);
    guard.#stopped = stopped;
    return guard;
  }

  get capMicrousd(): number {
    return Math.floor(this.#capNano / NANO_PER_MICRO);
  }
  get spentMicrousd(): number {
    return Math.ceil(this.#spentNano / NANO_PER_MICRO);
  }
  get outstandingMicrousd(): number {
    return Math.ceil(this.#heldNano / NANO_PER_MICRO);
  }
  get remainingMicrousd(): number {
    return Math.max(0, Math.floor((this.#capNano - this.#spentNano - this.#heldNano) / NANO_PER_MICRO));
  }
  /** How many runs cost more than the worst case they were admitted at. */
  get overWorstCase(): number {
    return this.#overWorstCase;
  }
  /** How many calls were refused before they were sent. */
  get refusedCalls(): number {
    return this.#refusedCalls;
  }
  get stopped(): "unpriced_spend" | "bound_exceeded" | null {
    return this.#stopped;
  }

  /** Whether a run may start, with this much room under the cap. For a run whose calls are not held
   * one by one, the amount is its worst case, and a run that costs more is counted as over it
   * (`overWorstCase`). For a run whose calls are held, it is only an estimate of the room the run
   * needs: the cap is held call by call, and nothing can be over an estimate. */
  admit(microusd: number, basis: "worst_case" | "estimate" = "worst_case"): Admission {
    // An amount that is not a number would compare false against the cap, and fail open.
    if (!Number.isFinite(microusd) || microusd < 0)
      throw new RangeError(`a run is admitted at a number of micro-dollars, zero or more (was ${String(microusd)})`);
    if (this.#stopped) return { admitted: false, reason: this.#stopped, detail: STOPPED[this.#stopped] };
    if (this.#spentNano + this.#heldNano + microusd * NANO_PER_MICRO > this.#capNano) {
      return {
        admitted: false,
        reason: "cap_reached",
        detail:
          `${dollars(this.remainingMicrousd)} is left under the cap of ${dollars(this.#capNano / NANO_PER_MICRO)}; ` +
          (basis === "worst_case"
            ? `this run could cost up to ${dollars(microusd)}.`
            : `a run is started only when there is room for ${dollars(microusd)}.`),
      };
    }
    this.#lastWorstCase = basis === "worst_case" ? microusd : Number.POSITIVE_INFINITY;
    return { admitted: true };
  }

  /** For a run whose calls were not held one by one (an arm that reports its own cost). */
  settle(run: { costMicrousd: number; unpricedCalls: number }): void {
    this.#spentNano += Math.max(0, run.costMicrousd) * NANO_PER_MICRO;
    if (run.costMicrousd > this.#lastWorstCase) this.#overWorstCase += 1;
    if (run.unpricedCalls > 0) this.#stop("unpriced_spend");
  }

  /** Holds the most a call can cost. A call that fits only once calls in flight have returned waits
   * for them; one that cannot fit under the cap at all is refused. */
  reserve(nanoUsd: number, signal?: AbortSignal): Promise<Reservation> {
    // An amount that is not a number would compare false against the cap, and fail open.
    if (!Number.isFinite(nanoUsd) || nanoUsd < 0)
      throw new RangeError(`a reservation has to be a number of nano-dollars, zero or more (was ${String(nanoUsd)})`);
    const now = this.#decide(nanoUsd);
    if (now) return Promise.resolve(now);
    if (signal?.aborted) return Promise.resolve({ ok: false, why: "aborted" });
    return new Promise((resolve) => {
      const entry = {
        nano: nanoUsd,
        settle: (answer: Reservation) => {
          signal?.removeEventListener("abort", leave);
          resolve(answer);
        },
      };
      const leave = () => {
        this.#waiting = this.#waiting.filter((each) => each !== entry);
        resolve({ ok: false, why: "aborted" });
      };
      signal?.addEventListener("abort", leave, { once: true });
      this.#waiting.push(entry);
    });
  }

  /** A held call came back: what it cost replaces what was held for it. A cost that is not a number is
   * counted at what was held, and stops everything. */
  settleCall(reservedNano: number, costNano: number): void {
    this.#heldNano = Math.max(0, this.#heldNano - reservedNano);
    if (!Number.isFinite(costNano)) {
      this.#spentNano += reservedNano;
      this.#stop("unpriced_spend");
      return;
    }
    this.#spentNano += Math.max(0, costNano);
    if (costNano > reservedNano) this.#stop("bound_exceeded");
    this.#admitWaiting();
  }

  /** Stops everything: a call used something its price on record does not cover, so the spend is only
   * a floor from here on. */
  halt(why: "unpriced_spend" | "bound_exceeded"): void {
    this.#stop(why);
  }

  /** The answer for a call right now, or null when it has to wait for calls in flight. */
  #decide(nanoUsd: number): Reservation | null {
    if (this.#stopped) {
      this.#refusedCalls += 1;
      return { ok: false, why: this.#stopped };
    }
    if (this.#spentNano + nanoUsd > this.#capNano) {
      this.#refusedCalls += 1;
      return { ok: false, why: "cap_reached" };
    }
    if (this.#spentNano + this.#heldNano + nanoUsd > this.#capNano) return null;
    this.#heldNano += nanoUsd;
    return { ok: true };
  }

  /** In the order they came: the first call that still has to wait keeps the rest waiting too. */
  #admitWaiting(): void {
    while (this.#waiting.length) {
      const answer = this.#decide(this.#waiting[0].nano);
      if (!answer) return;
      this.#waiting.shift()!.settle(answer);
    }
  }

  #stop(why: "unpriced_spend" | "bound_exceeded"): void {
    this.#stopped ??= why;
    this.#admitWaiting();
  }
}
