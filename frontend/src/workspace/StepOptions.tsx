/**
 * The options for one pipeline step.
 *
 * Deliberately not generated from a schema. Each step's choices need their own wording
 * and grouping, and in two cases a warning next to one option.
 */

import { AlertTriangle } from "lucide-react";
import type { PipelineConfig, StepId, StepView } from "../api";
import { Segmented, Select } from "../components/ui";

export function StepOptions({
  step,
  config,
  onChange,
}: {
  step: StepView;
  config: PipelineConfig;
  onChange: (next: PipelineConfig) => void;
}) {
  const patch = (section: StepId, values: Record<string, unknown>) =>
    onChange({ ...config, [section]: { ...config[section], ...values } });

  if (step.id === "missing_values") {
    const values = config.missing_values;
    return (
      <div className="space-y-3">
        <div>
          <label className="mb-1.5 block text-label text-muted">Numeric columns</label>
          <Select
            label="Numeric fill strategy"
            value={values.numeric_strategy}
            onChange={(v) => patch("missing_values", { numeric_strategy: v })}
            options={[
              { value: "median", label: "Median (robust to outliers)" },
              { value: "mean", label: "Mean" },
              { value: "constant", label: "Constant value" },
              { value: "forward_fill", label: "Forward fill" },
              { value: "backward_fill", label: "Backward fill" },
              { value: "drop_rows", label: "Drop rows with missing values" },
            ]}
          />
        </div>
        <div>
          <label className="mb-1.5 block text-label text-muted">Categorical columns</label>
          <Select
            label="Categorical fill strategy"
            value={values.categorical_strategy}
            onChange={(v) => patch("missing_values", { categorical_strategy: v })}
            options={[
              { value: "most_frequent", label: "Mode (most frequent value)" },
              { value: "constant", label: "Constant label" },
              { value: "forward_fill", label: "Forward fill" },
              { value: "backward_fill", label: "Backward fill" },
              { value: "drop_rows", label: "Drop rows with missing values" },
            ]}
          />
        </div>
        <div>
          <label className="mb-1.5 block text-label text-muted">
            Drop columns with more missing values than{" "}
            <span className="tnum text-text">
              {Math.round(values.drop_column_threshold * 100)}%
            </span>
          </label>
          <input
            type="range"
            min={0.1}
            max={0.95}
            step={0.05}
            value={values.drop_column_threshold}
            aria-label="Drop column threshold"
            onChange={(e) =>
              patch("missing_values", { drop_column_threshold: Number(e.target.value) })
            }
            className="w-full accent-[var(--color-accent)]"
          />
        </div>
      </div>
    );
  }

  if (step.id === "outliers") {
    const values = config.outliers;
    return (
      <div className="space-y-3">
        <div>
          <label className="mb-1.5 block text-label text-muted">Detection method</label>
          <Segmented
            label="Outlier method"
            value={values.method}
            onChange={(v) => patch("outliers", { method: v })}
            options={[
              { value: "iqr", label: "IQR", hint: "Interquartile range rule" },
              { value: "zscore", label: "Z-score", hint: "Standard deviations from the mean" },
            ]}
          />
        </div>
        <div>
          <label className="mb-1.5 block text-label text-muted">Treatment</label>
          <Select
            label="Outlier action"
            value={values.action}
            onChange={(v) => patch("outliers", { action: v })}
            options={[
              { value: "cap", label: "Cap at the bounds" },
              { value: "winsorize", label: "Winsorize to a percentile" },
              { value: "flag", label: "Flag only" },
              { value: "remove", label: "Remove the row" },
            ]}
          />
          {values.action === "remove" && (
            <p className="mt-2 flex gap-1.5 text-label text-warn">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              This is the only option that loses data. An unusually large real value and a
              mistyped one look identical from here.
            </p>
          )}
        </div>
        {values.method === "iqr" ? (
          <div>
            <label className="mb-1.5 block text-label text-muted">
              Multiplier{" "}
              <span className="tnum text-text">{values.iqr_multiplier}</span>
            </label>
            <input
              type="range" min={0.5} max={3} step={0.1}
              value={values.iqr_multiplier}
              aria-label="IQR multiplier"
              onChange={(e) => patch("outliers", { iqr_multiplier: Number(e.target.value) })}
              className="w-full accent-[var(--color-accent)]"
            />
          </div>
        ) : (
          <div>
            <label className="mb-1.5 block text-label text-muted">
              Threshold{" "}
              <span className="tnum text-text">{values.zscore_threshold}σ</span>
            </label>
            <input
              type="range" min={1} max={5} step={0.5}
              value={values.zscore_threshold}
              aria-label="Z-score threshold"
              onChange={(e) => patch("outliers", { zscore_threshold: Number(e.target.value) })}
              className="w-full accent-[var(--color-accent)]"
            />
          </div>
        )}
      </div>
    );
  }

  if (step.id === "encoding") {
    const values = config.encoding;
    return (
      <div className="space-y-3">
        <div>
          <label className="mb-1.5 block text-label text-muted">Binary columns</label>
          <Segmented
            label="Binary encoding"
            value={values.binary_method}
            onChange={(v) => patch("encoding", { binary_method: v })}
            options={[
              { value: "label", label: "0 / 1" },
              { value: "onehot", label: "One-hot" },
            ]}
          />
        </div>
        <div>
          <label className="mb-1.5 block text-label text-muted">
            Up to{" "}
            <span className="tnum text-text">{values.max_onehot_cardinality}</span>{" "}
            distinct values
          </label>
          <Select
            label="Low cardinality encoding"
            value={values.low_cardinality_method}
            onChange={(v) => patch("encoding", { low_cardinality_method: v })}
            options={[
              { value: "onehot", label: "One-hot (one column per value)" },
              { value: "ordinal", label: "Ordinal (one code per value)" },
              { value: "label", label: "Label (one code per value)" },
            ]}
          />
          <input
            type="range" min={2} max={50} step={1}
            value={values.max_onehot_cardinality}
            aria-label="One-hot cardinality threshold"
            onChange={(e) =>
              patch("encoding", { max_onehot_cardinality: Number(e.target.value) })
            }
            className="mt-2 w-full accent-[var(--color-accent)]"
          />
        </div>
        <div>
          <label className="mb-1.5 block text-label text-muted">Above that</label>
          <Select
            label="High cardinality encoding"
            value={values.high_cardinality_method}
            onChange={(v) => patch("encoding", { high_cardinality_method: v })}
            options={[
              { value: "frequency", label: "Frequency encoding" },
              { value: "target", label: "Target encoding, cross-fitted" },
              { value: "ordinal", label: "Ordinal (one code per value)" },
              { value: "drop", label: "Drop the column" },
            ]}
          />
          {values.high_cardinality_method === "target" && (
            <p className="mt-2 text-label text-muted">
              This reads the target column. scikit-learn cross-fits it internally, so the
              value a training row receives is computed from folds that exclude that row —
              but frequency encoding cannot leak at all.
            </p>
          )}
        </div>
      </div>
    );
  }

  if (step.id === "scaling") {
    return (
      <div>
        <label className="mb-1.5 block text-label text-muted">Method</label>
        <Segmented
          label="Scaler"
          value={config.scaling.method}
          onChange={(v) => patch("scaling", { method: v })}
          options={[
            { value: "standard", label: "Standard", hint: "Mean 0, standard deviation 1" },
            { value: "minmax", label: "Min–max", hint: "Range 0 to 1" },
            { value: "robust", label: "Robust", hint: "Median and interquartile range" },
          ]}
        />
        <p className="mt-2.5 text-label text-muted">
          {
            {
              standard: "Subtracts the mean and divides by the standard deviation.",
              minmax: "Rescales to 0 to 1 and keeps the shape of the distribution. One extreme value compresses the rest.",
              robust: "Subtracts the median and divides by the interquartile range, so extreme values do not set the scale.",
            }[config.scaling.method]
          }
        </p>
      </div>
    );
  }

  if (step.id === "duplicates") {
    return (
      <div>
        <label className="mb-1.5 block text-label text-muted">Which copy to keep</label>
        <Segmented
          label="Duplicate keep"
          value={config.duplicates.keep}
          onChange={(v) => patch("duplicates", { keep: v })}
          options={[
            { value: "first", label: "First" },
            { value: "last", label: "Last" },
          ]}
        />
      </div>
    );
  }

  if (step.id === "feature_selection") {
    const values = config.feature_selection;
    return (
      <div className="space-y-3">
        <div>
          <label className="mb-1.5 block text-label text-muted">
            Drop columns correlated above{" "}
            <span className="tnum text-text">
              {values.correlation_threshold ?? 0.95}
            </span>
          </label>
          <input
            type="range" min={0.7} max={1} step={0.01}
            value={values.correlation_threshold ?? 0.95}
            aria-label="Correlation threshold"
            onChange={(e) =>
              patch("feature_selection", { correlation_threshold: Number(e.target.value) })
            }
            className="w-full accent-[var(--color-accent)]"
          />
        </div>
        <label className="flex items-center gap-2 text-table text-text">
          <input
            type="checkbox"
            checked={values.mutual_information}
            onChange={(e) =>
              patch("feature_selection", {
                mutual_information: e.target.checked,
                top_k: e.target.checked ? (values.top_k ?? 10) : null,
              })
            }
            className="accent-[var(--color-accent)]"
          />
          Rank by mutual information with the target
        </label>
        {values.mutual_information && (
          <div>
            <label className="mb-1.5 block text-label text-muted">
              Keep the top <span className="tnum text-text">{values.top_k ?? 10}</span>
            </label>
            <input
              type="range" min={2} max={40} step={1}
              value={values.top_k ?? 10}
              aria-label="Top K features"
              onChange={(e) => patch("feature_selection", { top_k: Number(e.target.value) })}
              className="w-full accent-[var(--color-accent)]"
            />
          </div>
        )}
      </div>
    );
  }

  if (step.id === "imbalance") {
    return (
      <div>
        <label className="mb-1.5 block text-label text-muted">Action</label>
        <Select
          label="Imbalance action"
          value={config.imbalance.action}
          onChange={(v) => patch("imbalance", { action: v })}
          options={[
            { value: "report", label: "Report only" },
            { value: "oversample", label: "Oversample the smaller classes" },
            { value: "undersample", label: "Undersample the larger classes" },
            { value: "class_weight", label: "Report and suggest class weights" },
          ]}
        />
        {config.imbalance.action !== "report" && (
          <p className="mt-2 text-label text-muted">
            Applied to the training rows only. Resampling the held-out rows would mean
            testing against a distribution that does not exist.
          </p>
        )}
      </div>
    );
  }

  if (step.id === "data_types") {
    return (
      <div className="space-y-2">
        {(
          [
            ["coerce_numeric", "Convert numbers stored as text"],
            ["parse_dates", "Parse dates stored as text"],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="flex items-center gap-2 text-table text-text">
            <input
              type="checkbox"
              checked={config.data_types[key]}
              onChange={(e) => patch("data_types", { [key]: e.target.checked })}
              className="accent-[var(--color-accent)]"
            />
            {label}
          </label>
        ))}
      </div>
    );
  }

  return <p className="text-table text-faint">This step has no options.</p>;
}
