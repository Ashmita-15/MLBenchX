/** Everything recorded about one model. Each figure is shown only where it exists: a
 *  leaderboard stored before cross-validation has fewer of them, not zeros. */

import type { Leaderboard, ModelRow } from "../api";
import { duration, int, metricLabel, pct, plural, score, signed } from "../lib/format";
import { DIAGNOSES } from "../lib/models";
import { ConfusionMatrix } from "./bars";
import { FoldChart } from "./charts";
import { Alert, Badge, KeyValues, Status, SubHeading } from "./ui";

export function ModelInspector({ model, board }: { model: ModelRow; board: Leaderboard }) {
  const metric = metricLabel(board.primary_metric);
  const heading = (
    <div className="px-5 pt-6 pb-2 md:px-7">
      <h3 className="flex flex-wrap items-center gap-2 text-section font-semibold">
        {model.label}
        {model.recommended ? <Badge tone="accent">Recommended</Badge> : null}
      </h3>
      <p className="text-label text-muted">
        {model.rank ? `Rank ${model.rank} of ${board.models.filter((one) => one.rank).length}` : "Not ranked"}
      </p>
    </div>
  );
  if (model.status !== "succeeded") {
    return (
      <>
        {heading}
        <div className="p-4">
          <Alert tone={model.status === "failed" ? "danger" : "warn"} title={model.status === "failed" ? "This model failed" : "This model was skipped"}>
            {model.reason}
          </Alert>
        </div>
      </>
    );
  }

  const diagnosis = model.diagnosis;
  const reading = diagnosis ? DIAGNOSES[diagnosis.verdict] : null;
  const scalar = Object.entries(model.metrics ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === "number");
  const matrix = model.metrics?.confusion_matrix as number[][] | undefined;
  const labels = model.metrics?.labels as string[] | undefined;
  const bar = board.baseline.metrics;

  return (
    <>
      {heading}
      <section className="px-5 py-5 md:px-7">
        <SubHeading>{metric}</SubHeading>
        <KeyValues
          items={[
            ...(model.cv_mean != null
              ? [{ label: "CV mean ± SD", value: `${score(model.cv_mean)} ± ${score(model.cv_std)}`, note: `${model.cv_folds} folds of the training rows` }]
              : []),
            ...(model.train_score != null ? [{ label: "Training", value: score(model.train_score) }] : []),
            ...(model.generalization_gap != null ? [{ label: "Training minus CV", value: signed(model.generalization_gap, 4) }] : []),
            { label: "Held-out", value: score(model.primary_metric_value) },
            ...(model.margin_over_baseline != null
              ? [{ label: "Held-out minus baseline", value: signed(model.margin_over_baseline, 4), note: model.beats_baseline ? undefined : "Does not beat the trivial baseline" }]
              : []),
          ]}
        />
      </section>
      {model.cv_scores?.length ? (
        <section className="border-t border-line px-5 py-5 md:px-7">
          <SubHeading aside="Dashed line: mean">Score by fold</SubHeading>
          <FoldChart scores={model.cv_scores} mean={model.cv_mean ?? null} metric={metric} />
          {model.cv_failed_folds ? <p className="text-label text-warn">{plural(model.cv_failed_folds, "fold")} failed. {model.cv_reason}</p> : null}
        </section>
      ) : (
        <section className="border-t border-line px-5 py-5 md:px-7 text-table text-muted">
          {model.cv_reason ?? "This run was stored before cross-validation was recorded."}
        </section>
      )}
      {diagnosis && reading ? (
        <section className="border-t border-line px-5 py-5 md:px-7">
          <SubHeading aside="Heuristic, not proof">Diagnosis</SubHeading>
          <p className="text-table font-medium"><Status kind={reading.kind}>{reading.label}</Status></p>
          <p className="mt-1 text-table text-muted">{diagnosis.detail}</p>
        </section>
      ) : null}
      <section className="border-t border-line px-5 py-5 md:px-7">
        <SubHeading>Held-out metrics</SubHeading>
        <table className="w-full text-table">
          <thead>
            <tr className="border-b border-line text-label text-faint">
              <th scope="col" className="py-2 text-left font-medium">Metric</th>
              <th scope="col" className="py-2 pl-3 text-right font-medium">Model</th>
              <th scope="col" className="py-2 pl-3 text-right font-medium">Baseline</th>
            </tr>
          </thead>
          <tbody>
            {scalar.map(([key, value]) => (
              <tr key={key} className="border-b border-line last:border-b-0">
                <th scope="row" className="py-2 text-left font-normal text-muted">{metricLabel(key)}</th>
                <td className="tnum py-2 pl-3 text-right">{score(value)}</td>
                <td className="tnum py-2 pl-3 text-right text-muted">{typeof bar?.[key] === "number" ? score(bar[key]) : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {matrix && labels ? (
        <section className="border-t border-line px-5 py-5 md:px-7">
          <SubHeading aside="Held-out rows">Confusion matrix</SubHeading>
          <ConfusionMatrix matrix={matrix} labels={labels} />
        </section>
      ) : null}
      <section className="border-t border-line px-5 py-5 md:px-7">
        <SubHeading>Fit</SubHeading>
        <KeyValues
          items={[
            {
              label: "Rows used",
              value: `${int(model.n_train_rows_used ?? 0)} of ${int(model.n_train_rows_available ?? 0)}`,
              note: model.sampled ? model.sampling_note : undefined,
            },
            { label: "Features", value: model.n_features ?? "–" },
            { label: "Fit time", value: duration(model.train_ms) },
            ...(model.cv_ms != null ? [{ label: "Cross-validation time", value: duration(model.cv_ms) }] : []),
            ...(model.inference_ms != null
              ? [{ label: "Inference time", value: duration(model.inference_ms), note: `One pass over ${int(model.inference_rows ?? 0)} held-out rows` }]
              : []),
            { label: "Seed", value: board.seed },
            { label: "Held-out share", value: pct(board.split.n_test_rows / Math.max(1, board.split.n_test_rows + board.split.n_train_rows)) },
          ]}
        />
      </section>
    </>
  );
}
