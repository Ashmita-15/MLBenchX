/**
 * Where each of the 891 dots sits, and how it looks, at every step of the story.
 *
 * Pure functions of the stage size. The canvas only interpolates between what these return,
 * so every count and grouping on screen comes from `ROWS` and nowhere else.
 */

import { RECORDED_RUN } from "../recordedRun";
import { ROWS } from "./rows";

export const STEPS = ["Rows", "Split", "Gaps", "Fill", "Train", "Validate", "Compare", "Test"] as const;
export const TRAIN = STEPS.indexOf("Train");
const VALIDATE = STEPS.indexOf("Validate");
export const COMPARE = STEPS.indexOf("Compare");
/** Cross-validation holds out each of the five folds once. */
export const ROUNDS = 5;
/** Models are listed best first, so the selected one is at the top. */
const SELECTED = RECORDED_RUN.models[0];

type Rgb = readonly [number, number, number];
const GOLD: Rgb = [255, 197, 61];
const PERIWINKLE: Rgb = [163, 173, 246];
const CORAL: Rgb = [255, 138, 117];
const WHITE: Rgb = [255, 255, 255];

/** x, y, radius, red, green, blue, opacity, hollow (0 or 1). */
export const FIELDS = 8;

export type Label = {
  key: string;
  x: number;
  y: number;
  text: string;
  detail?: string;
  align: "left" | "center";
  /** A rule is a line: the row of a scale, or a tick on it. */
  size: "large" | "small" | "rule";
  width?: number;
  height?: number;
};
export type Formation = { dots: Float32Array; labels: Label[] };

const ids = ROWS.map((_, index) => index);
export const TRAINING = ids.filter((index) => ROWS[index].fold !== null);
export const HELD_OUT = ids.filter((index) => ROWS[index].fold === null);
const NO_AGE = TRAINING.filter((index) => ROWS[index].age === null);
const WITH_AGE = TRAINING.filter((index) => ROWS[index].age !== null);
/** The training median, 28.5, sits in the bin for ages 25 to 29. */
const MEDIAN_BIN = 5;
const BINS = 17;
const PER_ROW = 4;
const bins = Array.from({ length: BINS }, (_, bin) =>
  WITH_AGE.filter((index) => Math.floor((ROWS[index].age ?? 0) / 5) === bin),
);
const TALLEST = Math.ceil((bins[MEDIAN_BIN].length + NO_AGE.length) / PER_ROW);

const correct = (index: number) => ROWS[index].predicted === ROWS[index].survived;
const survivedShare = (rows: number[]) =>
  `${((rows.filter((index) => ROWS[index].survived).length / rows.length) * 100).toFixed(1)}% survived`;

/** A phone on its side: no room for the step buttons or the strip of unused rows. */
export const isShort = (height: number) => height < 480;

/** Text beside the dots, or above it when the stage is narrow. */
export const isWide = (width: number, height: number) => width >= 900 || (width >= 640 && width > height * 1.25);

/** `heroBottom` is where the opening text ends, so the band can use all the room below it.
 *  `round` is the fold sitting the exam while the models train. */
export function arrange(step: number, width: number, height: number, heroBottom: number, round: number): Formation {
  const dots = new Float32Array(ROWS.length * FIELDS);
  const labels: Label[] = [];
  const wide = isWide(width, height);
  const short = isShort(height);

  const put = (index: number, x: number, y: number, radius: number, color: Rgb, opacity = 1, hollow = 0) =>
    dots.set([x, y, radius, ...color, opacity, hollow], index * FIELDS);
  const byTarget = (index: number) => (ROWS[index].survived ? GOLD : PERIWINKLE);
  /** Fill a block row by row from its top left. */
  const block = (rows: number[], left: number, top: number, columns: number, gap: number, draw: (index: number, x: number, y: number) => void) => {
    rows.forEach((index, at) => draw(index, left + ((at % columns) + 0.5) * gap, top + (Math.floor(at / columns) + 0.5) * gap));
    return Math.ceil(rows.length / columns) * gap;
  };

  if (step === 0) {
    const top = heroBottom + 28;
    const room = Math.max(40, height - (short ? 14 : 76) - top);
    // These widths divide 891, so the band ends on a full row.
    const even = [27, 33, 81, 99].find((columns) => (891 / columns) * (width / columns) <= room);
    const columns = even && (891 / even) * (width / even) > room * 0.55 ? even : Math.ceil(Math.sqrt((891 * width) / room));
    const gap = width / columns;
    const spare = room - Math.ceil(891 / columns) * gap;
    block(ids, 0, top + spare / 2, columns, gap, (index, x, y) => put(index, x, y, gap * 0.33, byTarget(index)));
    return { dots, labels };
  }

  const margin = width >= 768 ? 48 : 20;
  const left = wide ? width * 0.44 : margin;
  const across = width - margin - left;
  const top = wide ? Math.max(short ? 66 : 84, height * 0.14) : 68;
  const bottom = short ? height - 18 : wide ? height - 104 : height * 0.55;

  /** The rows a step does not use, kept in view as a thin strip under it. */
  const strip = (rows: number[], text: string, hollow: number) => {
    if (short) {
      rows.forEach((index) => put(index, left, height + 10, 1, PERIWINKLE, 0, hollow));
      return bottom;
    }
    const gap = Math.min(5, across / 80);
    const columns = Math.floor((across * (rows.length > 300 ? 0.62 : 0.4)) / gap);
    const tall = Math.ceil(rows.length / columns) * gap;
    block(rows, left, bottom - tall, columns, gap, (index, x, y) => put(index, x, y, gap * 0.34, PERIWINKLE, 0.75, hollow));
    labels.push({ key: "strip", x: left + columns * gap + 12, y: bottom - tall / 2 - 9, text, align: "left", size: "small" });
    return bottom - tall - (wide ? 44 : 22);
  };

  if (step === 1) {
    const room = bottom - top - 52;
    const gutter = across * 0.07;
    let gap = Math.min(22, Math.sqrt((across * 0.68 * room) / TRAINING.length));
    while (Math.ceil(TRAINING.length / Math.floor((across * 0.68) / gap)) * gap > room) gap *= 0.98;
    const columns = Math.floor((across * 0.68) / gap);
    const right = left + columns * gap + gutter;
    const heldColumns = Math.max(4, Math.floor((left + across - right) / gap));
    block(TRAINING, left, top + 52, columns, gap, (index, x, y) => put(index, x, y, gap * 0.34, byTarget(index)));
    block(HELD_OUT, right, top + 52, heldColumns, gap, (index, x, y) => put(index, x, y, gap * 0.32, byTarget(index), 1, 1));
    labels.push(
      { key: "a", x: left, y: top, text: `${TRAINING.length} training`, detail: survivedShare(TRAINING), align: "left", size: "large" },
      { key: "b", x: right, y: top, text: `${HELD_OUT.length} held out`, detail: survivedShare(HELD_OUT), align: "left", size: "large" },
    );
    return { dots, labels };
  }

  if (step === 2 || step === 3) {
    const base = strip(HELD_OUT, `${HELD_OUT.length} held out, untouched`, 1) - 24;
    const binWidth = across / BINS;
    const gap = Math.min(binWidth / (PER_ROW + 0.9), (base - top - 30) / TALLEST);
    const stack = (rows: number[], bin: number, from: number, color: Rgb) =>
      rows.forEach((index, at) => {
        const place = from + at;
        put(
          index,
          left + bin * binWidth + (binWidth - PER_ROW * gap) / 2 + ((place % PER_ROW) + 0.5) * gap,
          base - (Math.floor(place / PER_ROW) + 0.5) * gap,
          gap * 0.36,
          color,
        );
      });
    bins.forEach((rows, bin) => stack(rows, bin, 0, PERIWINKLE));
    for (let age = 0; age <= 80; age += 20) {
      labels.push({ key: `age${age}`, x: left + (age / 5) * binWidth, y: base + 5, text: age === 0 ? "Age 0" : `${age}`, align: "left", size: "small" });
    }
    if (step === 2) {
      const from = left + binWidth * 9;
      block(NO_AGE, from, top + 34, Math.floor((binWidth * 8) / (gap * 1.15)), gap * 1.15, (index, x, y) => put(index, x, y, gap * 0.42, WHITE));
      labels.push({ key: "a", x: from, y: top, text: `${NO_AGE.length} with no age`, align: "left", size: "large" });
    } else {
      stack(NO_AGE, MEDIAN_BIN, bins[MEDIAN_BIN].length, WHITE);
      labels.push({
        key: "a",
        x: left + (MEDIAN_BIN + 1) * binWidth + 14,
        y: base - TALLEST * gap,
        text: `${NO_AGE.length} filled with 28.5`,
        align: "left",
        size: "large",
      });
    }
    return { dots, labels };
  }

  if (step === TRAIN || step === VALIDATE) {
    const base = strip(HELD_OUT, `${HELD_OUT.length} held out, untouched`, 1) - 26;
    const columns = 7;
    const slot = across / 5;
    const stacked = Math.ceil(143 / columns);
    // Both steps use the same stacks, so rows change colour in place between them.
    const lift = short ? 14 : 26;
    const gap = Math.min(slot / (columns + 1.2), (base - top - 34 - lift) / stacked);
    SELECTED.folds.forEach((value, fold) => {
      const rows = TRAINING.filter((index) => ROWS[index].fold === fold);
      // From the bottom up, so the wrong ones collect at the top of each stack.
      const ordered = [...rows.filter(correct), ...rows.filter((index) => !correct(index))];
      const start = left + fold * slot;
      const exam = step === TRAIN && fold === round;
      const floor = base - (exam ? lift : 0);
      ordered.forEach((index, at) => {
        const [x, y] = [start + ((at % columns) + 0.5) * gap, floor - (Math.floor(at / columns) + 0.5) * gap];
        if (exam) put(index, x, y, gap * 0.34, WHITE, 1, 1);
        else if (step === TRAIN) put(index, x, y, gap * 0.34, byTarget(index));
        else put(index, x, y, gap * 0.34, correct(index) ? PERIWINKLE : CORAL, 1, correct(index) ? 0 : 1);
      });
      const middle = start + (columns * gap) / 2;
      const above = floor - stacked * gap - 32;
      if (step === VALIDATE) labels.push({ key: `score${fold}`, x: middle, y: above, text: value.toFixed(3), align: "center", size: "large" });
      else if (exam) labels.push({ key: `exam${fold}`, x: middle, y: above, text: "Exam", align: "center", size: "large" });
      labels.push({ key: `fold${fold}`, x: middle, y: base + 5, text: wide ? `Fold ${fold + 1}` : `${fold + 1}`, align: "center", size: "small" });
    });
    return { dots, labels };
  }

  if (step === COMPARE) {
    const base = strip(HELD_OUT, `${HELD_OUT.length} held out, untouched`, 1) - 26;
    const names = width >= 900 ? 192 : 0;
    const means = 58;
    const [low, high] = [0.7, 0.85];
    const at = (value: number) => left + names + 10 + ((value - low) / (high - low)) * (across - names - means - 20);
    const tall = (base - top) / RECORDED_RUN.models.length;
    const radius = Math.min(wide ? 8 : 6, tall * 0.16);
    RECORDED_RUN.models.forEach((model, place) => {
      const y = top + (place + (names ? 0.5 : 0.68)) * tall;
      labels.push(
        { key: `line${place}`, x: at(low), y, text: "", align: "left", size: "rule", width: at(high) - at(low), height: 1 },
        { key: `mean${place}`, x: at(model.cv) - 1, y: y - radius * 2.1, text: "", align: "left", size: "rule", width: 2, height: radius * 4.2 },
        { key: `name${place}`, x: left, y: names ? y - 12 : y - tall * 0.62, text: model.label, align: "left", size: names ? "large" : "small" },
        { key: `cv${place}`, x: left + across - means + 6, y: y - 12, text: model.cv.toFixed(3), align: "left", size: "large" },
      );
    });
    TRAINING.forEach((index, order) => {
      // Every model predicted every row. Sharing the rows out lets each fold's dots
      // travel to that fold's score, six models at a time.
      const place = order % RECORDED_RUN.models.length;
      const fold = ROWS[index].fold ?? 0;
      const y = top + (place + (names ? 0.5 : 0.68)) * tall;
      put(index, at(RECORDED_RUN.models[place].folds[fold]), y + (fold % 2 ? 0.55 : -0.55) * radius, radius, place === 0 ? GOLD : PERIWINKLE);
    });
    for (const tick of [0.7, 0.75, 0.8, 0.85]) {
      labels.push({ key: `tick${tick}`, x: at(tick), y: base + 5, text: tick.toFixed(2), align: "center", size: "small" });
    }
    return { dots, labels };
  }

  const base = strip(TRAINING, `${TRAINING.length} training rows`, 0);
  const pick = (survived: boolean, right: boolean) => HELD_OUT.filter((index) => ROWS[index].survived === survived && correct(index) === right);
  const head = wide ? 34 : 28;
  const gap = Math.min(32, (across * 0.6) / 13, (base - top - head * 2 - (wide ? 28 : 12)) / 13);
  const second = left + 13 * gap + across * 0.08;
  let y = top;
  for (const survived of [false, true]) {
    const [right, wrong] = [pick(survived, true), pick(survived, false)];
    const name = survived ? "survived" : "died";
    const tall = Math.max(
      block(right, left, y + head, 13, gap, (index, px, py) => put(index, px, py, gap * 0.36, survived ? GOLD : PERIWINKLE)),
      block(wrong, second, y + head, 5, gap, (index, px, py) => put(index, px, py, gap * 0.34, CORAL, 1, 1)),
    );
    labels.push(
      { key: `right-${name}`, x: left, y, text: `${right.length} ${name}, as predicted`, align: "left", size: "large" },
      { key: `wrong-${name}`, x: second, y, text: `${wrong.length} missed`, align: "left", size: "large" },
    );
    y += head + tall + (wide ? 28 : 12);
  }
  return { dots, labels };
}
