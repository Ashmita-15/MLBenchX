import { metricLabel } from "./format";

/** The plan's wording with the established term for each concept. The backend writes
 *  these sentences; only the vocabulary is aligned, never a number or a claim. */
export function technical(text: string): string {
  return text
    .replace(/\bhave no value\b/g, "are missing a value")
    .replace(/Numeric with no gaps — nothing needs doing before scaling\./, "Numeric with no missing values. No transformation is needed before scaling.")
    .replace(/(\d+) blank\(s\) are filled with the most common value first/, "$1 missing value(s) are replaced with the mode first")
    .replace(/A separate yes\/no column records which rows were blank/, "A missing-value indicator records which rows were missing")
    .replace(/, because at (\S+) the fact of being missing may itself carry information/, ", because at $1 missingness may be informative")
    .replace(/of this column is empty in/, "of this column is missing in")
    .replace(/a copy of the answer\b/g, "a copy of the target variable")
    .replace(/the answer column\b/g, "the target column")
    .replace(/derived from the answer\b/g, "derived from the target variable")
    .replace(/looks? like the answer\b/g, (match) => match.replace("the answer", "the target variable"))
    .replace(/\bmost common value\b/g, "mode")
    .replace(/\bcells are blank\b/g, "cells are missing")
    .replace(/\b(Filled|No) blanks\b/g, (_, word: string) => `${word} missing values`)
    .replace(/\b(\d[\d,]*) blank\(s\)/g, "$1 missing value(s)")
    .replace(/\bno blanks\b/g, "no missing values")
    .replace(/\bis blank\b/g, "is missing");
}

/** A server sentence naming a metric by its key, with the metric's readable name. */
export function namedMetric(text: string, metric: string): string {
  return text.replaceAll(metric, metricLabel(metric));
}

/** The server's short tags, in the terms the rest of the interface uses. */
const FLAGS: Record<string, string> = {
  "looks like the answer": "Possible target leakage",
  "never changes": "Constant",
  "too empty to use": "Mostly missing, usually dropped",
  "mostly blank": "Over half missing",
  "free text": "Free text",
  "date/time": "Date/time",
};
export const flagLabel = (flag: string): string => FLAGS[flag] ?? flag;

export function skewReading(skew: number): string {
  const size = Math.abs(skew);
  if (size < 0.5) return "approximately symmetric";
  const tail = skew > 0 ? "right" : "left";
  return size < 1 ? `moderate ${tail} skew` : `strong ${tail} skew`;
}
