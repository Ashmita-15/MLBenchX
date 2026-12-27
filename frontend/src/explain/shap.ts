/** Reading a stored SHAP explanation: its units, and its values in words. */

import type { ExplainedColumn, ExplainedRow, Explanation, ShapDetail, TableValue } from "../api";
import { num, pct, signed } from "../lib/format";

/** The row-by-row detail, or null for a result that has none. */
export function shapDetail(explanation: Explanation | null): (Explanation & ShapDetail) | null {
  return explanation?.is_shap && explanation.examples && explanation.output && explanation.overview
    ? (explanation as Explanation & ShapDetail)
    : null;
}

export type Unit = {
  /** What the output is called in a sentence. */
  noun: string;
  /** A position on the output's scale. */
  level: (value: number) => string;
  /** A signed move along it. */
  push: (value: number) => string;
  /** The size of a move, without direction. */
  size: (value: number) => string;
};

const minus = (value: number, text: string) => (value < 0 && Number(text) !== 0 ? `−${text}` : text);

/** `largest` sets the precision, so a chart of small pushes does not print a row of zeros. */
export function unitOf(kind: ShapDetail["output"]["kind"], largest: number): Unit {
  if (kind === "probability") {
    const digits = largest < 0.02 ? 2 : 1;
    return {
      noun: "probability",
      level: (value) => pct(value),
      push: (value) => `${signed(value * 100, digits)} pts`,
      size: (value) => `${(value * 100).toFixed(digits)} pts`,
    };
  }
  if (kind === "score") {
    return {
      noun: "score",
      level: (value) => minus(value, Math.abs(value).toFixed(3)),
      push: (value) => signed(value, 3),
      size: (value) => value.toFixed(3),
    };
  }
  return {
    noun: "prediction",
    level: (value) => minus(value, num(Math.abs(value))),
    push: (value) => (value === 0 ? "0" : `${value > 0 ? "+" : "−"}${num(Math.abs(value))}`),
    size: (value) => num(value),
  };
}

/** A table value as printed: no thousands separators, because 1912 may be a year. */
export function shown(value: TableValue): string {
  if (value === null) return "Blank";
  if (typeof value === "boolean") return value ? "True" : "False";
  return String(value);
}

/** What this row held in a column, or what the model was given if that is not known. */
export function rowValue(piece: ExplainedColumn): string {
  if (piece.value === undefined) {
    const prepared = Object.entries(piece.prepared ?? {});
    return prepared.length === 1
      ? `${num(prepared[0][1])} (prepared)`
      : `${prepared.map(([name, value]) => `${name} ${num(value)}`).join(", ")} (prepared)`;
  }
  if (piece.value === null && piece.filled !== undefined) return `Blank, filled with ${num(piece.filled)}`;
  return shown(piece.value);
}

export function exampleName(example: ExplainedRow): string {
  if (example.rule === "closest") return "The closest call";
  if (example.rule === "mistake") return "The biggest mistake";
  return example.explained === null ? "A typical row" : `A typical ${shown(example.predicted)}`;
}

export function exampleRule(example: ExplainedRow): string {
  if (example.rule === "closest") return "the held-out prediction that came nearest to going another way";
  if (example.rule === "mistake")
    return example.explained === null ? "the held-out prediction furthest from the truth" : "the wrong prediction the model was most sure of";
  return example.explained === null
    ? "the held-out prediction with a middling error"
    : `a correct prediction from the middle of all the correct ${shown(example.predicted)} predictions`;
}
