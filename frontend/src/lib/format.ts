/**
 * Every number and technical name the interface prints goes through here, so a score
 * has the same precision and a transformation the same name on every screen.
 */

import type { PlanAction } from "../api";

export const int = (value: number): string => value.toLocaleString("en-US");

export function pct(rate: number, digits = 1): string {
  if (rate > 0 && rate < 0.001) return "<0.1%";
  const text = (rate * 100).toFixed(digits);
  return `${digits > 0 ? text.replace(/\.0+$/, "") : text}%`;
}

/** A measured value for reading: integers whole, everything else to four figures. */
export function num(value: unknown): string {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isFinite(n)) return "–";
  if (Number.isInteger(n)) return int(n);
  const magnitude = Math.abs(n);
  if (magnitude >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 1 });
  if (magnitude < 0.0001) return n.toExponential(2);
  return String(Number(n.toPrecision(4)));
}

/** A model score. A missing score is a dash and never a zero. */
export function score(value: unknown, digits = 4): string {
  return typeof value === "number" && Number.isFinite(value) ? value.toFixed(digits) : "–";
}

export function signed(value: number, digits = 1): string {
  const text = Math.abs(value).toFixed(digits);
  if (Number(text) === 0) return Number(0).toFixed(digits);
  return `${value > 0 ? "+" : "−"}${text}`;
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "–";
  // The server records whole milliseconds, so a zero means "under one", not "no time".
  if (ms < 1) return "<1 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

export function bytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return `${(value / 1024 ** 3).toFixed(1)} GB`;
}

/** The server stores UTC and sends some timestamps without an offset. */
export function parseTime(iso: string): Date {
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "–";
  const date = parseTime(iso);
  if (Number.isNaN(date.getTime())) return "–";
  return date.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function fileFormat(filename: string): string {
  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  const names: Record<string, string> = {
    csv: "CSV", tsv: "TSV", txt: "Text", xlsx: "Excel", xls: "Excel", xlsm: "Excel",
    json: "JSON", jsonl: "JSON Lines", ndjson: "JSON Lines", parquet: "Parquet", pq: "Parquet",
  };
  return names[extension] ?? (extension ? extension.toUpperCase() : "Unknown");
}

const METRICS: Record<string, string> = {
  accuracy: "Accuracy",
  f1_macro: "Macro F1",
  precision_macro: "Macro precision",
  recall_macro: "Macro recall",
  roc_auc: "ROC AUC",
  r2: "R²",
  rmse: "RMSE",
  mae: "MAE",
  mse: "MSE",
};
export const metricLabel = (key: string): string => METRICS[key] ?? key.replaceAll("_", " ");

/** RMSE and friends improve downwards; everything else here improves upwards. */
export const lowerIsBetter = (key: string): boolean => ["rmse", "mae", "mse"].includes(key);

export const ACTION_LABELS: Record<PlanAction, string> = {
  keep: "Keep unchanged",
  drop: "Drop column",
  impute_median: "Median imputation",
  impute_mean: "Mean imputation",
  impute_mode: "Mode imputation",
  impute_constant: "Constant imputation",
  encode_binary: "Binary encoding",
  encode_onehot: "One-hot encoding",
  encode_ordinal: "Ordinal encoding",
  encode_target: "Target encoding",
  encode_frequency: "Frequency encoding",
  datetime_expand: "Date expansion",
  passthrough: "Pass through",
};
export const actionLabel = (action: string): string =>
  ACTION_LABELS[action as PlanAction] ?? action.replaceAll("_", " ");

const KINDS: Record<string, string> = {
  numeric: "Numeric",
  categorical: "Categorical",
  boolean: "Boolean",
  datetime: "Date/time",
  text: "Text",
  constant: "Constant",
};
export const kindLabel = (kind: string): string => KINDS[kind] ?? kind;

export const capitalise = (text: string): string =>
  text ? text[0].toUpperCase() + text.slice(1) : text;

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${int(count)} ${count === 1 ? one : many}`;
