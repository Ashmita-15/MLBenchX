/**
 * What a transformation does to a column, worked out on the reader's own values.
 *
 * The inspector draws the result; this file decides what can be stated.
 *
 * What this will not do
 * ---------------------
 * Every number here has to be one the pipeline would really produce, which rules out
 * more than it first appears:
 *
 * * **Imputation is shown as its own step, not as a final value.** Filling `Age` writes
 *   the median, 28.3 — and then scaling runs and the value in the feature matrix is
 *   -0.084. Showing "missing → 28.3" as the output would be wrong about the result, so
 *   the fill is labelled as the fill and the later rescale is stated when the plan has
 *   a scaler on.
 * * **Frequency and target encoding get no numbers at all.** Frequency encoding fits on
 *   the training fold, so the share in the profile — computed over every row — is close
 *   to it but is not it. Target encoding is cross-fitted and cannot be derived here at
 *   all. Both are described by their rule instead.
 * * **A truncated category list says so.** The profile returns at most five values, so
 *   the output columns are only named in full when `n_unique` confirms there are no
 *   more.
 *
 * What it can state exactly, because the encoders are deterministic and sorted:
 * one-hot and ordinal/binary mappings. Both were checked against a real run on
 * `titanic.csv` rather than taken from the scikit-learn defaults — `female` really does
 * become 0 and `male` 1, and `Embarked` really does become `Embarked_C`, `_Q`, `_S` in
 * that order.
 */

import type { ColumnPlan, ColumnProfile, PlanOptions } from "../api";
import { num as readable } from "../lib/format";

/** The `from` of a mapping that starts at a missing value. */
export const MISSING = "(missing)";

/** A row of the before/after table: one input value and what it becomes. */
export type Mapping = { from: string; to: string[] };

export type TransformationShape = {
  /** The output column names, in the order the pipeline produces them. */
  outputs: string[];
  /** Example rows, drawn from the reader's own data. Empty when none can be shown. */
  mappings: Mapping[];
  /** Stated under the table. Carries anything the numbers cannot. */
  note?: string;
  /** True when the category list was cut short by the profile's five-value cap. */
  truncated?: boolean;
};

function sortedCategories(profile: ColumnProfile | undefined): {
  values: string[];
  complete: boolean;
} {
  const values = (profile?.top_values ?? []).map((v) => String(v.value));
  // sklearn sorts categories when it fits, so sorted order is the output order — but
  // `top_values` arrives sorted by frequency, so it has to be re-sorted here.
  const sorted = [...values].sort((a, b) => a.localeCompare(b));
  const complete = profile ? profile.n_unique <= values.length : false;
  return { values: sorted, complete };
}

export function describeTransformation(
  column: ColumnPlan,
  profile: ColumnProfile | undefined,
  options: PlanOptions,
): TransformationShape | null {
  const name = column.column;
  const scaled = options.scaler !== "none";
  const rescale = scaled
    ? " Numeric columns are scaled afterwards, so the prepared table does not contain this number."
    : "";

  switch (column.action) {
    case "encode_binary":
    case "encode_ordinal": {
      const { values, complete } = sortedCategories(profile);
      if (values.length === 0) return null;
      return {
        outputs: [name],
        mappings: values.map((v, i) => ({ from: v, to: [String(i)] })),
        truncated: !complete,
        note:
          column.action === "encode_ordinal"
            ? "Codes follow alphabetical order, which is arbitrary: a model will read the categories as ordered and evenly spaced. One-hot encoding avoids this at the cost of more columns."
            : "Two values fit in one 0/1 column. Codes follow alphabetical order.",
      };
    }

    case "encode_onehot": {
      const { values, complete } = sortedCategories(profile);
      if (values.length === 0) return null;
      const outputs = values.map((v) => `${name}_${v}`);
      return {
        outputs,
        mappings: values.map((v) => ({
          from: v,
          to: values.map((other) => (other === v ? "1" : "0")),
        })),
        truncated: !complete,
        note: `${name} becomes ${complete ? outputs.length : profile?.n_unique ?? outputs.length} columns, one per category. No ordering is implied.`,
      };
    }

    case "encode_frequency": {
      const { values } = sortedCategories(profile);
      if (values.length === 0) return null;
      return {
        outputs: [name],
        mappings: [],
        note: "Each value is replaced by its frequency in the training rows. The target is not used. The fitted frequencies are not listed here: the profile measures the full dataset, so its shares differ slightly.",
      };
    }

    case "encode_target":
      return {
        outputs: [name],
        mappings: [],
        note: "Each value is replaced by the mean outcome recorded for it, cross-fitted so that no row contributes to its own encoding. The values are produced during fitting and cannot be shown in advance.",
      };

    case "datetime_expand": {
      const example = profile?.top_values?.[0]?.value;
      const parts = [
        "year",
        "month",
        "month_sin",
        "month_cos",
        "day",
        "day_sin",
        "day_cos",
        "dayofweek",
        "dayofweek_sin",
        "dayofweek_cos",
        "hour",
        "hour_sin",
        "hour_cos",
      ];
      return {
        outputs: parts.map((p) => `${name}_${p}`),
        mappings: example ? [{ from: String(example), to: ["13 columns"] }] : [],
        note: "The sine and cosine pairs place cyclic parts on a circle, so December is adjacent to January.",
      };
    }

    case "impute_median":
    case "impute_mean":
    case "impute_mode":
    case "impute_constant": {
      const key = column.action === "impute_mean" ? "mean" : "median";
      const fill = column.stats?.[key];
      const blanks = column.stats?.["n_missing"];
      const word = {
        impute_mean: "mean",
        impute_median: "median",
        impute_mode: "most frequent value",
        impute_constant: "configured constant",
      }[column.action];
      // Only the mean and the median are in the plan's statistics. The mode and the
      // constant are named, never guessed at.
      const known = column.action === "impute_mean" || column.action === "impute_median";
      return {
        outputs: column.add_indicator ? [name, `${name}_was_missing`] : [name],
        mappings:
          !known || fill === undefined
            ? []
            : [{ from: MISSING, to: column.add_indicator ? [readable(fill), "1"] : [readable(fill)] }],
        note:
          `${blanks ? `${Number(blanks).toLocaleString()} missing training value${Number(blanks) === 1 ? "" : "s"}` : "Missing values"}` +
          ` replaced with the ${word} of the training rows. The same value is applied to held-out rows.${rescale}`,
      };
    }

    case "drop":
      return {
        outputs: [],
        mappings: [],
        note: "The column is removed before fitting and no model sees it.",
      };

    case "passthrough":
      return null;

    case "keep":
      return scaled
        ? {
            outputs: [name],
            mappings: [],
            note: "Values are unchanged, then scaled with the other numeric columns.",
          }
        : null;

    default:
      return null;
  }
}
