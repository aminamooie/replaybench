// A world, and one run's session in it.
//
// A world is data. Its tools are pure functions of that data and of what they are asked: no clock, no
// randomness, no network. The same calls replay to the same answers, so two arms that behave the same
// way are scored the same way, and a difference between them is the arm's, not the world's. Each run
// gets a frozen copy of its world, so a tool that tries to change it fails loudly instead of changing
// what the next run is answered from. Keeping clocks and randomness out of a tool is the bench
// author's part: nothing here can see them, though a regrade notices a tool that answers differently.
//
// A tool answers the way a tool must answer an agent: with a status ("ok", "empty", "invalid",
// "unavailable") and, when it has one, a reason in words. It never throws: a tool that throws is a
// broken world, and the run stops loudly instead of scoring the arm on it.
//
// A session is one run against a world. It hands the arm the tools, plants the faults the case calls
// for (a tool made unavailable on its nth call, or for the whole run), and keeps the world's own
// record of the run: every call, what it asked, what it answered, and the refs it handed out. Checks
// read that record, never the arm's account of it: an arm cannot report a tool result it was not
// given.

export type ToolAnswer = { readonly status: string; readonly [key: string]: unknown };

/** A copy of a value that nothing can change, all the way down. */
export function deepFrozenCopy<T>(value: T): T {
  const freeze = (item: unknown): void => {
    if (item === null || typeof item !== "object" || Object.isFrozen(item)) return;
    Object.freeze(item);
    for (const inner of Object.values(item)) freeze(inner);
  };
  const copy = structuredClone(value);
  freeze(copy);
  return copy;
}

/** A tool of a world: a pure function of the world and what it is asked. */
export type ToolFn<W> = (world: W, asked: any) => ToolAnswer;

export type ToolSet<W> = Readonly<Record<string, ToolFn<W>>>;

/** What a planted fault answers with. */
export type Unavailable = { status: "unavailable"; reason: string };

/** A planted failure of a tool, so that recovery is measured instead of assumed. */
export interface Fault {
  id: string;
  tool: string;
  /** Which call to that tool fails, counting from 1; "every" is an outage that lasts the whole run. */
  call: number | "every";
  /** What the tool says instead of answering. */
  reason: string;
}

/** One call, as the world kept it. */
export interface ToolCall {
  tool: string;
  status: string;
  /** What the call asked, as it was asked. */
  asked?: unknown;
  /** What the world answered (or the planted fault, instead of it). */
  answer: ToolAnswer;
  /** The refs this call handed to the arm. */
  refs: string[];
  /** The planted fault that answered instead of the tool. */
  fault?: string;
}

/** The tools as an arm calls them: what each was asked, answered by the world (or by a planted fault). */
export type BoundTools<W, T extends ToolSet<W>> = {
  readonly [K in keyof T]: (asked: Parameters<T[K]>[1]) => ReturnType<T[K]> | Unavailable;
};

export interface Session<W, T extends ToolSet<W>> {
  readonly world: W;
  readonly tools: BoundTools<W, T>;
  /** Every call, in the order made. */
  readonly log: readonly ToolCall[];
  /** Every ref a tool handed out in this run, in first-seen order. */
  returnedRefs(): string[];
  /** The planted faults this run met, in the order met. */
  faultsMet(): string[];
  callsByTool(): Record<string, number>;
}

export interface SessionOptions {
  faults?: readonly Fault[];
  /** The refs in an answer (default: every string under a key named "ref", anywhere in it). */
  refsOf?: (tool: string, answer: ToolAnswer) => string[];
}

/** A world that broke its own contract. Not an arm's failure: the benchmark itself is wrong. */
export class WorldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorldError";
  }
}

/** Every string under a key named "ref", anywhere in a value, in the order found. */
export function refsIn(value: unknown): string[] {
  const found: string[] = [];
  const visit = (item: unknown): void => {
    if (Array.isArray(item)) {
      item.forEach(visit);
      return;
    }
    if (item === null || typeof item !== "object") return;
    for (const [key, inner] of Object.entries(item)) {
      if (key === "ref" && typeof inner === "string") found.push(inner);
      else visit(inner);
    }
  };
  visit(value);
  return [...new Set(found)];
}

export function openSession<W, T extends ToolSet<W>>(world: W, tools: T, options: SessionOptions = {}): Session<W, T> {
  const faults = options.faults ?? [];
  const refsOf = options.refsOf ?? ((_tool: string, answer: ToolAnswer) => refsIn(answer));
  const log: ToolCall[] = [];
  const counts = new Map<string, number>();
  const met: string[] = [];

  const call = (name: string, asked: unknown): ToolAnswer => {
    const fn = tools[name];
    const number = (counts.get(name) ?? 0) + 1;
    counts.set(name, number);
    // What was asked is kept as it was asked, whatever the arm does with its own copy afterwards.
    const kept = asked === undefined ? {} : { asked: structuredClone(asked) };
    const fault = faults.find(
      (candidate) => candidate.tool === name && (candidate.call === number || candidate.call === "every"),
    );
    if (fault) {
      if (!met.includes(fault.id)) met.push(fault.id);
      const planted = { status: "unavailable", reason: fault.reason };
      log.push({ tool: name, status: "unavailable", ...kept, answer: planted, refs: [], fault: fault.id });
      return { ...planted };
    }
    let answer: ToolAnswer;
    try {
      answer = fn(world, structuredClone(asked));
    } catch (error) {
      // A tool answers in words; one that throws is a broken world, not an arm's failure.
      throw new WorldError(
        `The tool "${name}" threw instead of answering: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (answer === null || typeof answer !== "object" || typeof (answer as { status?: unknown }).status !== "string") {
      throw new WorldError(
        `The tool "${name}" answered without a status. A tool answers "ok", "empty", "invalid" or "unavailable", in words, and never otherwise.`,
      );
    }
    log.push({
      tool: name,
      status: answer.status,
      ...kept,
      answer: structuredClone(answer),
      refs: refsOf(name, answer),
    });
    // The arm gets its own copy: nothing it does to an answer changes the world or its record.
    return structuredClone(answer);
  };

  const bound = Object.fromEntries(
    Object.keys(tools).map((name) => [name, (asked: unknown) => call(name, asked)]),
  ) as unknown as BoundTools<W, T>;
  return {
    world,
    tools: bound,
    log,
    returnedRefs: () => [...new Set(log.flatMap((entry) => entry.refs))],
    faultsMet: () => [...met],
    callsByTool: () => {
      const byTool: Record<string, number> = {};
      for (const entry of log) byTool[entry.tool] = (byTool[entry.tool] ?? 0) + 1;
      return byTool;
    },
  };
}
