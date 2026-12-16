// The README's two figures, drawn from the fault demonstrations' own numbers (`faults.ts`), never from
// numbers written here: what each harness makes of each injected fault, and what crash safety costs in
// runs. `npm run figures` writes them to docs/figures/, light and dark, and a test fails when a committed
// figure is not what the demonstrations give now. The faults overview also comes narrow, light and dark,
// for a screen under 600 px wide: the same rows, one under the other, in type a phone can read.
//
// One validated palette: two series (billed, blue; counted against the cap, orange), each value printed
// at its bar's tip, with a legend; status shown by an icon (a check or a cross) beside words that say it;
// text always in ink. A README image has no hover: every number is printed, and the README's table holds
// all of them.

import type { FaultFacts } from "./faults.js";

export type Theme = "light" | "dark";

interface Palette {
  surface: string;
  border: string;
  borderOpacity: string;
  ink: string;
  secondary: string;
  grid: string;
  axis: string;
  billed: string;
  counted: string;
  good: string;
  critical: string;
  onStatus: string;
}

const PALETTES: Record<Theme, Palette> = {
  light: {
    surface: "#ffffff",
    border: "#0b0b0b",
    borderOpacity: "0.1",
    ink: "#191919",
    secondary: "#666666",
    grid: "#e7e7e7",
    axis: "#c2c2c2",
    billed: "#257de0",
    counted: "#f47230",
    good: "#0aac23",
    critical: "#dc3c3d",
    onStatus: "#ffffff",
  },
  dark: {
    surface: "#191919",
    border: "#ffffff",
    borderOpacity: "0.1",
    ink: "#efefef",
    secondary: "#9c9c9c",
    grid: "#303030",
    axis: "#474747",
    billed: "#338ced",
    counted: "#e76624",
    good: "#0aac23",
    critical: "#dc3c3d",
    onStatus: "#ffffff",
  },
};

const WIDTH = 960;
const MARGIN = 32;
/** The phone figure: 400 wide, so that at a phone's 358 px its 13 to 20 px type shows at 11.6 to 17.9 px. */
const SMALL_WIDTH = 400;
const SMALL_MARGIN = 20;

/** A coordinate, to a tenth of a pixel: the same numbers always print the same. */
const num = (value: number): string => String(Math.round(value * 10) / 10);
const money = (microusd: number): string => `$${(microusd / 1_000_000).toFixed(4)}`;
const escape = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** A generous guess at a line's width, so that a viewer's wider font still fits. */
const widthOf = (text: string, size: number, bold: boolean): number => text.length * size * (bold ? 0.6 : 0.56);

/** Words in lines no wider than `max`, as few lines as that allows, and as even as they can be: the
 * narrowest width that needs no more lines, so no word is left alone at the end. */
function wrap(text: string, size: number, bold: boolean, max: number): string[] {
  const greedy = (limit: number): string[] => {
    const lines: string[] = [];
    let line = "";
    for (const word of text.split(" ")) {
      const longer = line ? `${line} ${word}` : word;
      if (line && widthOf(longer, size, bold) > limit) {
        lines.push(line);
        line = word;
      } else line = longer;
    }
    if (line) lines.push(line);
    return lines;
  };
  const fewest = greedy(max).length;
  if (fewest < 2) return greedy(max);
  let low = 0;
  let high = max;
  for (let step = 0; step < 24; step += 1) {
    const middle = (low + high) / 2;
    if (greedy(middle).length <= fewest) high = middle;
    else low = middle;
  }
  return greedy(high);
}

interface TextStyle {
  size: number;
  fill: string;
  bold?: boolean;
  anchor?: "middle" | "end";
  numeric?: boolean;
}

const text = (x: number, y: number, content: string, style: TextStyle): string =>
  `<text x="${num(x)}" y="${num(y)}" font-size="${style.size}"` +
  (style.bold ? ` font-weight="600"` : "") +
  (style.anchor ? ` text-anchor="${style.anchor}"` : "") +
  (style.numeric ? ` class="num"` : "") +
  ` fill="${style.fill}">${escape(content)}</text>`;

function open(height: number, title: string, description: string, palette: Palette, width = WIDTH): string[] {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${num(height)}" viewBox="0 0 ${width} ${num(height)}" role="img" aria-labelledby="title desc">`,
    `<title id="title">${escape(title)}</title>`,
    `<desc id="desc">${escape(description)}</desc>`,
    `<style>text{font-family:system-ui,-apple-system,"Segoe UI",sans-serif}.num{font-variant-numeric:tabular-nums}</style>`,
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${num(height - 1)}" rx="16" fill="${palette.surface}" stroke="${palette.border}" stroke-opacity="${palette.borderOpacity}"/>`,
  ];
}

/** A status mark: a check (caught) or a cross (missed) in a filled circle, set before the words that say it. */
function mark(x: number, baseline: number, caught: boolean, palette: Palette): string {
  const cx = x + 9;
  const cy = baseline - 5;
  const path = caught
    ? `M${num(cx - 4.5)} ${num(cy + 0.5)}L${num(cx - 1.5)} ${num(cy + 3.5)}L${num(cx + 4.5)} ${num(cy - 3)}`
    : `M${num(cx - 3.5)} ${num(cy - 3.5)}L${num(cx + 3.5)} ${num(cy + 3.5)}M${num(cx + 3.5)} ${num(cy - 3.5)}L${num(cx - 3.5)} ${num(cy + 3.5)}`;
  return (
    `<circle cx="${num(cx)}" cy="${num(cy)}" r="9" fill="${caught ? palette.good : palette.critical}"/>` +
    `<path d="${path}" fill="none" stroke="${palette.onStatus}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
  );
}

interface Cell {
  caught: boolean;
  head: string;
  detail: string;
}

interface Row {
  fault: string;
  baseline: Cell;
  replaybench: Cell;
}

/** Each fault, and what each harness made of it, in a few words; every number from the facts. */
function rowsOf(facts: FaultFacts): Row[] {
  const { runs, unchecked, loosened, crash, overloaded, capRunsOut } = facts;
  const { capMicrousd: cap, killed, restarted } = crash;
  const promotes = (yes: boolean): string => (yes ? "Promotes it" : "Does not promote it");
  const gate = (verdict: string): string => `Gate: ${verdict.toUpperCase()}`;
  const versus = (billed: number, limit: number, same: boolean): string =>
    `Billed ${money(billed)} against ${same ? "the same" : `a ${money(limit)}`} cap`;
  const lost = killed.baselineRecordedMicrousd < killed.baselineBilledMicrousd;
  return [
    {
      fault: "Right answers the agent never checked",
      baseline: {
        caught: !unchecked.baselinePromotes,
        head: promotes(unchecked.baselinePromotes),
        detail: `${unchecked.baselineDelivered} of ${runs} delivered`,
      },
      replaybench: {
        caught: unchecked.gate !== "eligible",
        head: gate(unchecked.gate),
        detail: `${unchecked.unbacked} runs call a place open without an hours lookup`,
      },
    },
    {
      fault: "Checks loosened before the candidate's runs",
      baseline: {
        caught: !loosened.baselinePromotes,
        head: promotes(loosened.baselinePromotes),
        detail: `${loosened.baselineDelivered} of ${runs}, under the loosened checks`,
      },
      replaybench: {
        caught: loosened.gate !== "eligible",
        head: gate(loosened.gate),
        detail: `Graded by different code. Graded again: ${loosened.regradedDelivered} of ${runs}`,
      },
    },
    {
      fault: "Process killed mid-call, then started again",
      baseline: {
        caught: !lost && restarted.baselineBilledMicrousd <= cap,
        head: lost ? "Loses the call in flight" : "Records every call",
        detail: versus(restarted.baselineBilledMicrousd, cap, false),
      },
      replaybench: {
        caught:
          killed.replaybenchRecordedMicrousd >= killed.replaybenchBilledMicrousd &&
          restarted.replaybenchBilledMicrousd <= cap,
        head: killed.replaybenchUnknownMicrousd > 0 ? "Counts it at its worst case" : "Records every call",
        detail: versus(restarted.replaybenchBilledMicrousd, cap, true),
      },
    },
    {
      fault: "Provider overloaded for one run",
      baseline: {
        caught: overloaded.baselineDelivered === runs,
        head: overloaded.baselineDelivered < runs ? "Blames the agent, for good" : "Makes the run again",
        detail: `${overloaded.baselineDelivered} of ${runs} delivered`,
      },
      replaybench: {
        caught: overloaded.replaybenchFiled !== null && overloaded.replaybenchDelivered === runs,
        head: overloaded.replaybenchFiled !== null ? "Files it as incomplete" : "Does not file it",
        detail: `Started again: ${overloaded.replaybenchDelivered} of ${runs} delivered`,
      },
    },
    {
      fault: "A cap that runs out",
      baseline: {
        caught: capRunsOut.baselineBilledMicrousd <= capRunsOut.capMicrousd,
        head: capRunsOut.baselineBilledMicrousd > capRunsOut.capMicrousd ? "Goes over the cap" : "Stays within the cap",
        detail: versus(capRunsOut.baselineBilledMicrousd, capRunsOut.capMicrousd, false),
      },
      replaybench: {
        caught: capRunsOut.replaybenchBilledMicrousd <= capRunsOut.capMicrousd,
        head:
          capRunsOut.replaybenchBilledMicrousd > capRunsOut.capMicrousd ? "Goes over the cap" : "Stays within the cap",
        detail: versus(capRunsOut.replaybenchBilledMicrousd, capRunsOut.capMicrousd, true),
      },
    },
  ];
}

/** The cost, in runs, of holding each call at the most it could cost. */
function costLine(facts: FaultFacts): string {
  const { capMicrousd: cap, restarted } = facts.crash;
  return restarted.replaybenchRuns < restarted.baselineRuns
    ? `The cost: holding each call at its worst case stopped replaybench sooner, at ${restarted.replaybenchRuns} runs to the baseline's ${restarted.baselineRuns} under the same ${money(cap)} cap.`
    : `Holding each call at its worst case cost no runs here: ${restarted.replaybenchRuns} to the baseline's ${restarted.baselineRuns} under the same ${money(cap)} cap.`;
}

const SAFEGUARDS =
  "The baseline lacks these safeguards on purpose: these are controlled demonstrations, not a comparison with other frameworks.";

const OVERVIEW_TITLE = "What a deliberately minimal baseline and replaybench make of five injected faults";
const HEADLINE = "Same agents. Different measurement safeguards.";

/** One fault, and what each harness made of it, in words. */
const rowInWords = (row: Row): string =>
  `${row.fault}: the minimal baseline ${row.baseline.caught ? "catches it" : "misses it"} (${row.baseline.head}; ${row.baseline.detail}); replaybench ${row.replaybench.caught ? "catches it" : "misses it"} (${row.replaybench.head}; ${row.replaybench.detail}).`;

/** The small print under the overview. */
const noteOf = (facts: FaultFacts): string =>
  `${SAFEGUARDS} With nothing injected, the two judge ${facts.control.alike} of ${facts.control.of} runs alike; ` +
  "the README's table says why the other differs. Source: npm run faults.";

/** Everything the overview shows, in words, for a reader who cannot see it: the phone figure's description, and
 * the README's alt text, which a test holds to this. */
export function overviewInWords(facts: FaultFacts): string {
  const rows = rowsOf(facts);
  const caught = (cells: Cell[]): string => `${cells.filter((cell) => cell.caught).length} of ${rows.length}`;
  return [
    `${HEADLINE} In controlled demonstrations with scripted agents, a scripted provider and simulated amounts ($0 spent),`,
    `${rows.length} faults were injected while the same agents ran through a deliberately minimal baseline and through replaybench.`,
    `The baseline catches ${caught(rows.map((row) => row.baseline))}, and replaybench ${caught(rows.map((row) => row.replaybench))}.`,
    ...rows.map(rowInWords),
    costLine(facts),
    `With nothing injected, the two judge ${facts.control.alike} of ${facts.control.of} runs alike.`,
    SAFEGUARDS,
  ].join(" ");
}

function overview(facts: FaultFacts, theme: Theme): string {
  const palette = PALETTES[theme];
  const rows = rowsOf(facts);
  const columns = { fault: MARGIN, baseline: 290, replaybench: 620 };
  const widths = { fault: 236, baseline: 290, replaybench: WIDTH - MARGIN - columns.replaybench - 26 };
  const body: string[] = [];

  body.push(text(MARGIN, 56, HEADLINE, { size: 24, bold: true, fill: palette.ink }));
  body.push(
    text(MARGIN, 84, "Controlled fault demonstrations · scripted agents and provider · simulated amounts, $0 spent", {
      size: 15,
      fill: palette.secondary,
    }),
  );
  body.push(mark(MARGIN, 120, false, palette));
  body.push(text(MARGIN + 26, 120, "misses the fault", { size: 14, fill: palette.secondary }));
  body.push(mark(MARGIN + 170, 120, true, palette));
  body.push(text(MARGIN + 196, 120, "catches it", { size: 14, fill: palette.secondary }));

  const header = 164;
  body.push(text(columns.fault, header, "Injected fault", { size: 14, bold: true, fill: palette.secondary }));
  body.push(text(columns.baseline, header, "Minimal baseline", { size: 14, bold: true, fill: palette.secondary }));
  body.push(text(columns.replaybench, header, "replaybench", { size: 14, bold: true, fill: palette.secondary }));
  let y = header + 14;
  body.push(`<path d="M${MARGIN} ${num(y)}H${WIDTH - MARGIN}" stroke="${palette.axis}" stroke-width="1"/>`);

  const lineHeight = 20;
  const cell = (x: number, top: number, content: Cell, width: number): { lines: number; marks: string[] } => {
    const heads = wrap(content.head, 15, true, width);
    const details = wrap(content.detail, 14, false, width);
    const marks = [mark(x, top, content.caught, palette)];
    heads.forEach((line, index) =>
      marks.push(text(x + 26, top + index * lineHeight, line, { size: 15, bold: true, fill: palette.ink })),
    );
    details.forEach((line, index) =>
      marks.push(
        text(x + 26, top + (heads.length + index) * lineHeight, line, {
          size: 14,
          fill: palette.secondary,
          numeric: true,
        }),
      ),
    );
    return { lines: heads.length + details.length, marks };
  };
  for (const row of rows) {
    const top = y + 28;
    const faultLines = wrap(row.fault, 15, true, widths.fault);
    faultLines.forEach((line, index) =>
      body.push(text(columns.fault, top + index * lineHeight, line, { size: 15, bold: true, fill: palette.ink })),
    );
    const baseline = cell(columns.baseline, top, row.baseline, widths.baseline);
    const replaybench = cell(columns.replaybench, top, row.replaybench, widths.replaybench);
    body.push(...baseline.marks, ...replaybench.marks);
    const lines = Math.max(faultLines.length, baseline.lines, replaybench.lines);
    y = top + (lines - 1) * lineHeight + 16;
    body.push(`<path d="M${MARGIN} ${num(y)}H${WIDTH - MARGIN}" stroke="${palette.grid}" stroke-width="1"/>`);
  }

  y += 34;
  for (const line of wrap(costLine(facts), 16, true, WIDTH - 2 * MARGIN)) {
    body.push(text(MARGIN, y, line, { size: 16, bold: true, fill: palette.ink }));
    y += 22;
  }
  y += 4;
  for (const line of wrap(noteOf(facts), 13, false, WIDTH - 2 * MARGIN)) {
    body.push(text(MARGIN, y, line, { size: 13, fill: palette.secondary }));
    y += 19;
  }
  const height = y + 14;

  const description =
    rows.map(rowInWords).join(" ") +
    ` ${costLine(facts)} Scripted agents and provider, simulated amounts. ${SAFEGUARDS}`;
  return [...open(height, OVERVIEW_TITLE, description, palette), ...body, "</svg>", ""].join("\n");
}

/** The overview for a phone, from the same rows and in the same words: each fault, then what each harness made of
 * it, one under the other. */
function overviewSmall(facts: FaultFacts, theme: Theme): string {
  const palette = PALETTES[theme];
  const left = SMALL_MARGIN;
  const right = SMALL_WIDTH - SMALL_MARGIN;
  const indent = left + 26; // words beside a status mark
  const body: string[] = [];
  /** `content` wrapped to the right margin, a line every `step` from `top`; returns the last line's baseline. */
  const lines = (content: string, x: number, top: number, style: TextStyle, step: number): number => {
    const wrapped = wrap(content, style.size, style.bold ?? false, right - x);
    wrapped.forEach((line, index) => body.push(text(x, top + index * step, line, style)));
    return top + (wrapped.length - 1) * step;
  };
  const rule = (y: number, stroke: string): string =>
    `<path d="M${left} ${num(y)}H${right}" stroke="${stroke}" stroke-width="1"/>`;

  let y = lines(HEADLINE, left, 44, { size: 20, bold: true, fill: palette.ink }, 26);
  y = lines(
    "Controlled fault demonstrations with scripted agents and a scripted provider. Amounts are simulated, and $0 was spent.",
    left,
    y + 28,
    { size: 14, fill: palette.secondary },
    20,
  );
  y += 36;
  body.push(mark(left, y, false, palette), text(indent, y, "misses the fault", { size: 14, fill: palette.secondary }));
  body.push(
    mark(left + 170, y, true, palette),
    text(left + 196, y, "catches it", { size: 14, fill: palette.secondary }),
  );
  y += 20;
  body.push(rule(y, palette.axis));
  for (const row of rowsOf(facts)) {
    y = lines(row.fault, left, y + 32, { size: 16, bold: true, fill: palette.ink }, 22);
    for (const [harness, cell] of [
      ["Minimal baseline", row.baseline],
      ["replaybench", row.replaybench],
    ] as const) {
      y += 28;
      body.push(text(indent, y, harness, { size: 14, bold: true, fill: palette.secondary }));
      y += 22;
      body.push(mark(left, y, cell.caught, palette));
      y = lines(cell.head, indent, y, { size: 15, bold: true, fill: palette.ink }, 20);
      y = lines(cell.detail, indent, y + 20, { size: 14, fill: palette.secondary, numeric: true }, 20);
    }
    y += 22;
    body.push(rule(y, palette.grid));
  }
  y = lines(costLine(facts), left, y + 36, { size: 16, bold: true, fill: palette.ink }, 22);
  y = lines(noteOf(facts), left, y + 30, { size: 13, fill: palette.secondary }, 19);
  const height = y + 24;
  return [...open(height, OVERVIEW_TITLE, overviewInWords(facts), palette, SMALL_WIDTH), ...body, "</svg>", ""].join(
    "\n",
  );
}

/** The smallest round step that splits [0, top] into at most five, in micro-dollars. */
function stepFor(top: number): number {
  for (let scale = 1_000; ; scale *= 10)
    for (const factor of [1, 2, 2.5, 5]) if (Math.ceil(top / (factor * scale)) <= 5) return factor * scale;
}

/** A bar from the baseline at `x0` to `x1`: square where it starts, a 4px round end where the value is. */
function bar(x0: number, x1: number, y: number, height: number, fill: string): string {
  const radius = Math.min(4, (x1 - x0) / 2);
  return (
    `<path d="M${num(x0)} ${num(y)}H${num(x1 - radius)}A${radius} ${radius} 0 0 1 ${num(x1)} ${num(y + radius)}` +
    `V${num(y + height - radius)}A${radius} ${radius} 0 0 1 ${num(x1 - radius)} ${num(y + height)}H${num(x0)}Z" fill="${fill}"/>`
  );
}

function budget(facts: FaultFacts, theme: Theme): string {
  const palette = PALETTES[theme];
  const { capMicrousd: cap, restarted } = facts.crash;
  const groups = [
    {
      name: "Minimal baseline",
      billed: restarted.baselineBilledMicrousd,
      counted: restarted.baselineRecordedMicrousd,
      runs: restarted.baselineRuns,
    },
    {
      name: "replaybench",
      billed: restarted.replaybenchBilledMicrousd,
      counted: restarted.replaybenchRecordedMicrousd,
      runs: restarted.replaybenchRuns,
    },
  ];
  const top = Math.max(cap, ...groups.flatMap((group) => [group.billed, group.counted])) * 1.05;
  const step = stepFor(top);
  const max = Math.ceil(top / step) * step;
  const decimals = Math.max(2, (String(step / 1_000_000).split(".")[1] ?? "").length);
  const x0 = 210;
  const plotWidth = 620;
  const at = (value: number): number => x0 + (plotWidth * value) / max;
  const body: string[] = [];

  body.push(text(MARGIN, 56, "Crash safety has a throughput cost", { size: 24, bold: true, fill: palette.ink }));
  body.push(
    text(
      MARGIN,
      84,
      `One crash and restart under a ${money(cap)} cap · scripted provider · simulated dollars, $0 spent`,
      { size: 15, fill: palette.secondary },
    ),
  );
  body.push(
    text(MARGIN, 130, "What the provider billed, and what each harness counted against the cap", {
      size: 16,
      bold: true,
      fill: palette.ink,
    }),
  );
  const legend = 158;
  body.push(`<rect x="${MARGIN}" y="${legend - 11}" width="12" height="12" rx="2" fill="${palette.billed}"/>`);
  body.push(text(MARGIN + 18, legend, "Billed by the provider", { size: 13, fill: palette.secondary }));
  body.push(`<rect x="${MARGIN + 190}" y="${legend - 11}" width="12" height="12" rx="2" fill="${palette.counted}"/>`);
  body.push(text(MARGIN + 208, legend, "Counted against the cap", { size: 13, fill: palette.secondary }));

  const plotTop = 196;
  const thickness = 20;
  const pairGap = 4;
  const groupGap = 26;
  const pairHeight = 2 * thickness + pairGap;
  const plotBottom = plotTop + 8 + groups.length * pairHeight + (groups.length - 1) * groupGap + 8;
  for (let tick = 0; tick <= max + 1e-9; tick += step) {
    const x = at(tick);
    body.push(
      `<path d="M${num(x)} ${plotTop}V${num(plotBottom)}" stroke="${tick === 0 ? palette.axis : palette.grid}" stroke-width="1"/>`,
    );
    body.push(
      text(x, plotBottom + 18, `$${(tick / 1_000_000).toFixed(decimals)}`, {
        size: 12,
        fill: palette.secondary,
        anchor: "middle",
        numeric: true,
      }),
    );
  }
  groups.forEach((group, index) => {
    const y = plotTop + 8 + index * (pairHeight + groupGap);
    body.push(text(MARGIN, y + pairHeight / 2 + 5, group.name, { size: 14, bold: true, fill: palette.ink }));
    for (const [offset, value, fill] of [
      [0, group.billed, palette.billed],
      [thickness + pairGap, group.counted, palette.counted],
    ] as const) {
      body.push(bar(x0, at(value), y + offset, thickness, fill));
      body.push(text(at(value) + 6, y + offset + 14.5, money(value), { size: 13, fill: palette.ink, numeric: true }));
    }
  });
  const capX = at(cap);
  body.push(`<path d="M${num(capX)} ${plotTop - 4}V${num(plotBottom)}" stroke="${palette.ink}" stroke-width="2"/>`);
  body.push(
    text(capX, plotTop - 10, `Cap ${money(cap)}`, { size: 12, bold: true, fill: palette.ink, anchor: "middle" }),
  );

  let y = plotBottom + 66;
  body.push(
    text(MARGIN, y, `Runs finished under the same ${money(cap)} cap`, { size: 16, bold: true, fill: palette.ink }),
  );
  y += 18;
  const block = { width: 22, height: 16, gap: 6 };
  for (const group of groups) {
    body.push(text(MARGIN, y + 13, group.name, { size: 14, bold: true, fill: palette.ink }));
    for (let index = 0; index < group.runs; index += 1)
      body.push(
        `<rect x="${x0 + index * (block.width + block.gap)}" y="${num(y)}" width="${block.width}" height="${block.height}" rx="3" fill="${palette.secondary}"/>`,
      );
    body.push(
      text(x0 + group.runs * (block.width + block.gap) + 8, y + 13, `${group.runs} runs`, {
        size: 14,
        fill: palette.ink,
        numeric: true,
      }),
    );
    y += block.height + 14;
  }

  y += 30;
  const [baseline, replaybench] = groups;
  const lost =
    "replaybench counted the call lost in the crash at the most it could cost, since its real bill wasn't known. " +
    `Here it ${replaybench.billed <= cap ? "stayed within" : "went over"} the cap` +
    (replaybench.runs < baseline.runs
      ? `, and stopped sooner: ${replaybench.runs} runs to the baseline's ${baseline.runs}.`
      : ".");
  for (const line of wrap(lost, 15, true, WIDTH - 2 * MARGIN)) {
    body.push(text(MARGIN, y, line, { size: 15, bold: true, fill: palette.ink }));
    y += 21;
  }
  y += 4;
  const note = `Scripted provider and simulated dollars: one controlled example, not a throughput benchmark. ${SAFEGUARDS} Source: npm run faults.`;
  for (const line of wrap(note, 13, false, WIDTH - 2 * MARGIN)) {
    body.push(text(MARGIN, y, line, { size: 13, fill: palette.secondary }));
    y += 19;
  }
  const height = y + 14;

  const description =
    `After a crash and a restart under a ${money(cap)} cap, ` +
    groups
      .map(
        (group) =>
          `the ${group.name === "replaybench" ? "replaybench harness" : "minimal baseline"} was billed ${money(group.billed)}, counted ${money(group.counted)} against the cap, and finished ${group.runs} runs`,
      )
      .join("; ") +
    ". Scripted provider, simulated dollars.";
  return [
    ...open(
      height,
      "What crash safety costs: billed, counted against the cap, and runs finished",
      description,
      palette,
    ),
    ...body,
    "</svg>",
    "",
  ].join("\n");
}

/** A short table remains legible in a narrow README. Use the very same captured fault. */
function compactBudget(facts: FaultFacts): string {
  const { capMicrousd, restarted: s } = facts.crash;
  const rows: [string, string, string][] = [
    ["Bill", money(s.baselineBilledMicrousd), money(s.replaybenchBilledMicrousd)],
    ["Counted", money(s.baselineRecordedMicrousd), money(s.replaybenchRecordedMicrousd)],
    ["Finished", String(s.baselineRuns), String(s.replaybenchRuns)],
  ];
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="380" height="252" viewBox="0 0 380 252" role="img" aria-labelledby="t d">',
    '<title id="t">A crash and restart</title>',
    '<desc id="d">The count includes the reservation for a call whose outcome is unknown.</desc>',
    '<rect width="380" height="252" rx="13" fill="#102d3a"/>',
    '<g fill="#f2f7f9" font-family="system-ui,sans-serif" font-size="17">',
    `<text x="16" y="32" font-size="19" font-weight="650">Crash and restart · ${money(capMicrousd)} cap</text>`,
    '<text x="16" y="58" fill="#c3dfe6" font-size="15">Simulated provider and call prices</text>',
    '<text x="124" y="94" fill="#ffc095">Minimal</text><text x="247" y="94" fill="#92eed4">replaybench</text>',
    '<path stroke="#51707f" d="M15 108H365 M15 150H365 M15 191H365"/>',
    ...rows.map(([label, original, actual], i) => {
      const y = 137 + i * 41;
      return `<text x="16" y="${y}">${label}</text><text x="124" y="${y}">${original}</text><text x="247" y="${y}">${actual}</text>`;
    }),
    "</g></svg>",
    "",
  ].join("\n");
}

/** Every figure the README shows, by file name under docs/figures/. */
export function renderFigures(facts: FaultFacts): Record<string, string> {
  return {
    "faults-overview.svg": overview(facts, "light"),
    "faults-overview-dark.svg": overview(facts, "dark"),
    "faults-overview-small.svg": overviewSmall(facts, "light"),
    "faults-overview-small-dark.svg": overviewSmall(facts, "dark"),
    "budget-tradeoff.svg": budget(facts, "light"),
    "budget-tradeoff-small.svg": compactBudget(facts),
    "budget-tradeoff-dark.svg": budget(facts, "dark"),
  };
}
