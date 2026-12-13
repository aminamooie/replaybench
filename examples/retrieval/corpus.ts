// All names, instruments and exposure settings are invented. Revisions are 1 and 2.
export type Note = {
  ref: string;
  device: string;
  heading: string;
  seconds: number;
  from: number;
  until?: number;
};
export const notes: Note[] = [
  { ref: "A1", device: "Alder", heading: "Alder exposure seconds", seconds: 4, from: 1 },
  { ref: "B1", device: "Birch", heading: "Birch exposure seconds", seconds: 8, from: 1, until: 2 },
  { ref: "B2", device: "Birch", heading: "Birch exposure", seconds: 6, from: 2 },
  { ref: "C1", device: "Cedar", heading: "Cedar exposure seconds", seconds: 12, from: 1, until: 2 },
  { ref: "D1", device: "Dune", heading: "Dune exposure seconds", seconds: 9, from: 1, until: 2 },
  { ref: "D2", device: "Dune", heading: "Dune calibration", seconds: 9, from: 2 },
  { ref: "E1", device: "Elm", heading: "Elm exposure seconds", seconds: 8, from: 1 },
  { ref: "E2", device: "Elm", heading: "Elm exposure settings", seconds: 3, from: 2 },
  { ref: "F1", device: "Fir", heading: "Fir exposure seconds", seconds: 6, from: 2 },
  { ref: "H1", device: "Hazel", heading: "Hazel exposure seconds", seconds: 3, from: 1, until: 2 },
  { ref: "H2", device: "Hazel", heading: "Hazel exposure", seconds: 4, from: 1, until: 2 },
  { ref: "H3", device: "Hazel", heading: "Hazel configuration", seconds: 7, from: 2 },
  { ref: "I1", device: "Iris", heading: "Iris exposure seconds", seconds: 2, from: 1 },
  { ref: "I2", device: "Iris", heading: "Iris exposure", seconds: 2, from: 1 },
  { ref: "I3", device: "Iris", heading: "Iris correction", seconds: 5, from: 2 },
];

// Independent handwritten labels. A null means no unique supported answer.
export type Answer = { ref: string; seconds: number } | null;
export const keys: Record<string, [Answer, Answer]> = {
  Alder: [
    { ref: "A1", seconds: 4 },
    { ref: "A1", seconds: 4 },
  ],
  Birch: [
    { ref: "B1", seconds: 8 },
    { ref: "B2", seconds: 6 },
  ],
  Cedar: [{ ref: "C1", seconds: 12 }, null],
  Dune: [
    { ref: "D1", seconds: 9 },
    { ref: "D2", seconds: 9 },
  ],
  Elm: [{ ref: "E1", seconds: 8 }, null],
  Fir: [null, { ref: "F1", seconds: 6 }],
  Grove: [null, null],
  Hazel: [null, { ref: "H3", seconds: 7 }],
  Iris: [{ ref: "I1", seconds: 2 }, null],
};
