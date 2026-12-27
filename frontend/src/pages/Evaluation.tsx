/** Which model was selected, on what evidence, and how the others compare. */

import { useMemo, useState } from "react";
import type { Leaderboard, ModelRow, Recommendation, SavedModel } from "../api";
import { RankedBars } from "../components/bars";
import { DotField, FoldStrips } from "../components/DotField";
import { CvIntervals, ScoreComparison } from "../components/charts";
import { MasterDetail } from "../components/MasterDetail";
import { ModelInspector } from "../components/ModelInspector";
import { RunNotice } from "../components/RunNotice";
import { TuningPanel } from "../components/TuningPanel";
import { useResultsState } from "../components/useResultsState";
import { Alert, Button, ButtonLink, MetricStrip, Section, SortHeader, Status } from "../components/ui";
import { useExperiment } from "../experiment/context";
import { capitalise, duration, int, lowerIsBetter, metricLabel, pct, score, signed } from "../lib/format";
import { DIAGNOSES, bestOf } from "../lib/models";
import { modelHref, sectionHref } from "../lib/router";
import { useRunModels } from "../lib/useRunModels";
import { namedMetric } from "../lib/wording";
import { Page } from "../shell/AppShell";

type SortKey = "rank" | "label" | "cv" | "sd" | "train" | "gap" | "heldOut" | "fit" | "inference";

const READ: Record<SortKey, (row: ModelRow) => number | string | null | undefined> = {
  rank: (row) => row.rank,
  label: (row) => row.label,
  cv: (row) => row.cv_mean,
  sd: (row) => row.cv_std,
  train: (row) => row.train_score,
  gap: (row) => row.generalization_gap,
  heldOut: (row) => row.primary_metric_value,
  fit: (row) => row.train_ms,
  inference: (row) => row.inference_ms,
};

const cell = (value: number | null | undefined, digits = 4) => (value == null ? "–" : score(value, digits));

function LeaderboardTable({
  board,
  selected,
  onSelect,
  compared,
  onCompare,
}: {
  board: Leaderboard;
  selected: string | null;
  onSelect: (family: string) => void;
  compared: string[];
  onCompare: (family: string) => void;
}) {
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: "rank", descending: false });
  const hasCv = board.models.some((row) => row.cv_mean != null);
  const rows = [...board.models].sort((a, b) => {
    const [left, right] = [READ[sort.key](a), READ[sort.key](b)];
    // A model with no value goes last either way: missing is not the lowest score.
    if (left == null || right == null) return left == null ? (right == null ? 0 : 1) : -1;
    const order = typeof left === "string" ? left.localeCompare(String(right)) : left - Number(right);
    return sort.descending ? -order : order;
  });
  const head = (key: SortKey, label: string, className = "num") => (
    <th scope="col" className={className} aria-sort={sort.key === key ? (sort.descending ? "descending" : "ascending") : "none"}>
      <SortHeader
        active={sort.key === key}
        descending={sort.descending}
        onClick={() => setSort({ key, descending: sort.key === key ? !sort.descending : ["cv", "heldOut", "train"].includes(key) })}
      >
        {label}
      </SortHeader>
    </th>
  );
  return (
    <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Model leaderboard">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Compare</th>
            {head("rank", "Rank")}
            {head("label", "Model", "")}
            {hasCv ? head("cv", "CV mean") : null}
            {hasCv ? head("sd", "CV SD") : null}
            {head("heldOut", "Held-out")}
            {hasCv ? head("train", "Training") : null}
            {hasCv ? head("gap", "Gap") : null}
            {head("fit", "Fit time")}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.family} data-selectable data-selected={row.family === selected} className="cursor-pointer" onClick={() => onSelect(row.family)}>
              <td onClick={(event) => event.stopPropagation()}>
                <label className="inline-flex h-6 w-6 items-center justify-center">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-[var(--color-accent)]"
                    checked={compared.includes(row.family)}
                    disabled={row.status !== "succeeded"}
                    onChange={() => onCompare(row.family)}
                    aria-label={`Compare ${row.label}`}
                  />
                </label>
              </td>
              <td className="num">{row.rank ?? "–"}</td>
              <td>
                <button type="button" aria-pressed={row.family === selected} className="text-left font-medium whitespace-nowrap">{row.label}</button>
                {row.recommended ? <span className="block text-label font-medium text-accent">Recommended</span> : null}
                {row.status !== "succeeded" ? (
                  <span className="block text-label text-danger">{row.status === "failed" ? "Failed" : "Skipped"}: {row.reason}</span>
                ) : row.diagnosis ? (
                  <span className={`block text-label ${DIAGNOSES[row.diagnosis.verdict].kind === "warning" ? "text-warn" : "text-faint"}`}>
                    {DIAGNOSES[row.diagnosis.verdict].label}
                  </span>
                ) : null}
              </td>
              {hasCv ? <td className="num font-medium">{cell(row.cv_mean)}</td> : null}
              {hasCv ? <td className="num text-muted">{cell(row.cv_std)}</td> : null}
              <td className="num">{cell(row.primary_metric_value)}</td>
              {hasCv ? <td className="num text-muted">{cell(row.train_score)}</td> : null}
              {hasCv ? <td className="num text-muted">{row.generalization_gap == null ? "–" : signed(row.generalization_gap, 4)}</td> : null}
              <td className="num text-muted">{row.train_ms == null ? "–" : duration(row.train_ms)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The chosen models side by side, metric by metric. The best value in a row is bold. */
function ComparisonTable({ board, families }: { board: Leaderboard; families: string[] }) {
  const models = families.flatMap((family) => board.models.find((row) => row.family === family) ?? []);
  const keys = [...new Set(models.flatMap((row) => Object.entries(row.metrics ?? {}).filter(([, value]) => typeof value === "number").map(([key]) => key)))];
  type Line = { label: string; values: (number | null)[]; lower: boolean | null; show: (value: number) => string };
  const metric = metricLabel(board.primary_metric);
  const primaryLower = lowerIsBetter(board.primary_metric);
  const lines: Line[] = [
    { label: `${metric}, CV mean`, values: models.map((row) => row.cv_mean ?? null), lower: primaryLower, show: (v) => score(v) },
    { label: `${metric}, CV SD`, values: models.map((row) => row.cv_std ?? null), lower: true, show: (v) => score(v) },
    { label: `${metric}, training`, values: models.map((row) => row.train_score ?? null), lower: null, show: (v) => score(v) },
    { label: "Training minus CV", values: models.map((row) => row.generalization_gap ?? null), lower: null, show: (v) => signed(v, 4) },
    ...keys.map((key): Line => ({
      label: `${metricLabel(key)}, held-out`,
      values: models.map((row) => (typeof row.metrics?.[key] === "number" ? (row.metrics[key] as number) : null)),
      lower: lowerIsBetter(key),
      show: (v) => score(v),
    })),
    { label: "Fit time", values: models.map((row) => row.train_ms ?? null), lower: true, show: (v) => duration(v) },
    { label: "Inference time", values: models.map((row) => row.inference_ms ?? null), lower: true, show: (v) => duration(v) },
  ];
  return (
    <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Model comparison">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Measure</th>
            {models.map((row) => <th key={row.family} scope="col" className="num">{row.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {lines.filter((line) => line.values.some((value) => value !== null)).map((line) => {
            const known = line.values.filter((value): value is number => value !== null);
            const best = line.lower === null ? null : line.lower ? Math.min(...known) : Math.max(...known);
            return (
              <tr key={line.label}>
                <th scope="row" className="font-normal text-muted">{line.label}</th>
                {line.values.map((value, index) => (
                  <td key={index} className={`num ${value !== null && value === best ? "font-semibold" : ""}`}>{value === null ? "–" : line.show(value)}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SimilarDatasets({ recommendation }: { recommendation: Recommendation }) {
  if (recommendation.declined) {
    const reason = typeof recommendation.declined === "string" ? recommendation.declined : recommendation.declined.reason;
    return <p className="max-w-[90ch] text-table text-muted">{reason}</p>;
  }
  return (
    <div className="space-y-3">
      <p className="max-w-[90ch] text-table text-muted">
        These are scores the model families achieved on other datasets. They are not a forecast for this one.
      </p>
      <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Results on similar datasets">
        <table className="table">
          <thead><tr><th scope="col">Model</th><th scope="col" className="num">Weighted score</th><th scope="col" className="num">Spread</th><th scope="col" className="num">Datasets</th></tr></thead>
          <tbody>
            {recommendation.ranking.map((row) => (
              <tr key={row.family}><td>{row.label}</td><td className="num">{score(row.score, 3)}</td><td className="num">{score(row.spread, 3)}</td><td className="num">{row.neighbours_scored}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-label text-faint">
        Compared with {recommendation.neighbours.map((one) => `${one.dataset} (${pct(one.similarity, 0)} similar)`).join(", ")}.
      </p>
    </div>
  );
}

function Results({ board, models, onModels }: { board: Leaderboard; models: SavedModel[] | null; onModels: () => void }) {
  const { selectedModel, selectModel, recommendation, datasetId, pinned, plan, run, train, activity } = useExperiment();
  const [detailOpen, setDetailOpen] = useState(false);
  const [compared, setCompared] = useState<string[]>([]);
  const metric = metricLabel(board.primary_metric);
  const ranked = useMemo(
    () => board.models.filter((row) => row.status === "succeeded").sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99)),
    [board],
  );
  const points = ranked.map((row) => ({
    family: row.family,
    label: row.label,
    train: row.train_score ?? null,
    cv: row.cv_mean ?? null,
    sd: row.cv_std ?? null,
    heldOut: row.primary_metric_value,
  }));
  const hasCv = points.some((point) => point.cv !== null);
  const selectedByCv = board.selection?.basis === "cv";
  const best = bestOf(board);
  const selected = board.models.find((row) => row.family === selectedModel) ?? best ?? board.models[0];
  const barValue = board.baseline.metrics?.[board.primary_metric];
  const baseline = typeof barValue === "number" ? barValue : null;
  const gaps = ranked.filter((row) => row.generalization_gap != null);
  const timed = ranked.filter((row) => row.train_ms != null);
  const inferred = ranked.filter((row) => row.inference_ms != null);
  // The leakage caveat is the server's sentence. The baseline note is shown with the baseline.
  const caveats = board.notes.filter((note) => note !== board.baseline.note);
  const suffix = pinned ? run?.id : null;
  // Only when the plan on screen is the one this run used; another version may differ.
  const leaking =
    plan.data && plan.data.version === run?.plan_version
      ? plan.data.columns.filter((column) => column.warning?.severity === "critical" && column.action !== "drop" && column.column !== run?.target)
      : [];

  const choose = (family: string) => {
    selectModel(family);
    setDetailOpen(true);
  };

  return (
    <>
      {leaking.length ? (
        <Alert
          tone="danger"
          title="These scores may come from target leakage"
          action={<ButtonLink size="sm" href={sectionHref(datasetId, "preprocessing")}>Review the plan</ButtonLink>}
        >
          <span className="font-mono">{leaking.map((column) => column.column).join(", ")}</span>{" "}
          {leaking.length === 1 ? "was" : "were"} flagged as possible target leakage and included in this plan. If the value is not
          known at prediction time, the scores will not hold on new data.
        </Alert>
      ) : null}
      {best ? (
        <section aria-label="Selected model" className="space-y-8">
          <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-4">
            <div className="min-w-0 flex-1 basis-96 space-y-2">
            {board.selection ? (
              <p className="max-w-[80ch] text-[17px] leading-[1.5] text-text">{namedMetric(board.selection.explanation, board.primary_metric)}</p>
            ) : (
              <p className="max-w-[80ch] text-[17px] leading-[1.5] text-text">
                This run was stored before models were selected by cross-validation. The order follows held-out scores, so it is a ranking and not a recommendation.
              </p>
            )}
            {best.diagnosis ? (
              <p className="text-table text-muted">
                <Status kind={DIAGNOSES[best.diagnosis.verdict].kind}>{DIAGNOSES[best.diagnosis.verdict].label}</Status>{" "}
                (heuristic). {best.diagnosis.detail}
              </p>
            ) : null}
            </div>
            <span className="flex flex-wrap gap-2.5">
            <Button onClick={() => document.getElementById("tuning")?.scrollIntoView({ block: "center" })}>Look for better settings</Button>
            <Button
              onClick={() => {
                choose(best.family);
                document.getElementById("leaderboard")?.scrollIntoView({ block: "start" });
              }}
            >
              Inspect {best.label}
            </Button>
            </span>
          </div>
          <MetricStrip
            items={[
              best.cv_mean != null
                ? { label: `${metric}, CV mean ± SD`, value: `${score(best.cv_mean, 3)} ± ${score(best.cv_std, 3)}`, note: `${best.cv_folds} folds, training rows only` }
                : { label: "Cross-validation", value: "–", note: "Not recorded for this run" },
              {
                label: `${metric}, held-out`,
                value: score(best.primary_metric_value, 3),
                note: selectedByCv ? "Did not take part in selection" : "Also used to order the models",
              },
              { label: "Baseline, held-out", value: baseline === null ? "–" : score(baseline, 3), note: board.baseline.strategy ? `Strategy: ${board.baseline.strategy.replaceAll("_", " ")}` : undefined },
              {
                label: "Held-out minus baseline",
                value: best.margin_over_baseline == null ? "–" : signed(best.margin_over_baseline, 3),
                note: best.beats_baseline === false ? "Does not beat the baseline" : undefined,
              },
            ]}
          />
        </section>
      ) : (
        <Alert tone="danger" title="No model finished">Every model family failed or was skipped. The leaderboard lists each reason.</Alert>
      )}

      {best && models && !models.some((one) => one.kind === "winner") ? (
        <Alert
          tone="info"
          title="There is no saved model for this run"
          action={<Button size="sm" disabled={activity !== "idle"} onClick={() => void train({ force: true })}>Train again</Button>}
        >
          It was trained before models were saved, or its model was deleted. Training again makes one you can use.
        </Alert>
      ) : null}

      {caveats.length ? (
        <Alert tone="warn" title="How to read these scores">
          {caveats.map((note) => <p key={note}>{note}</p>)}
        </Alert>
      ) : null}

      <div className={hasCv ? "grid gap-6 xl:grid-cols-2" : ""}>
        {hasCv ? (
          <Section title="Cross-validated performance" note="Mean across folds. Bars show ± 1 standard deviation, not a confidence interval." framed>
            <CvIntervals points={points} metric={metric} />
          </Section>
        ) : null}
        <Section title={hasCv ? "Training, cross-validation and held-out" : "Held-out performance"} note={lowerIsBetter(board.primary_metric) ? "Lower is better" : "Higher is better"} framed>
          <ScoreComparison points={points} metric={metric} baseline={baseline} />
        </Section>
      </div>

      <section id="leaderboard" aria-label="Leaderboard" className="scroll-mt-24">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="font-display text-[24px] leading-[30px] font-semibold">Leaderboard</h2>
            <p className="text-label text-faint">
              Rank is the selection order. Sorting the table does not change it. Scores are {metric}.
            </p>
          </div>
        </div>
        <MasterDetail
          detailLabel="Model inspector"
          detailOpen={detailOpen}
          onBack={() => setDetailOpen(false)}
          master={
            <div className="space-y-5">
              <LeaderboardTable
                board={board}
                selected={selected?.family ?? null}
                onSelect={choose}
                compared={compared}
                onCompare={(family) =>
                  setCompared((now) => (now.includes(family) ? now.filter((one) => one !== family) : [...now, family]))
                }
              />
              <Section
                title="Model comparison"
                aside={
                  <span className="flex gap-2">
                    {compared.length ? <Button size="sm" variant="ghost" onClick={() => setCompared([])}>Clear</Button> : null}
                    {ranked.length > 1 && compared.length < 2 ? (
                      <Button size="sm" onClick={() => setCompared(ranked.slice(0, 2).map((row) => row.family))}>Compare top two</Button>
                    ) : null}
                  </span>
                }
              >
                {compared.length >= 2 ? (
                  <ComparisonTable board={board} families={compared} />
                ) : (
                  <p className="text-table text-muted">Select two or more models in the leaderboard to compare every metric.</p>
                )}
              </Section>
              <div className="grid gap-6 2xl:grid-cols-3">
                {gaps.length ? (
                  <Section title="Generalization gap" note={`Training minus CV ${metric}`} framed>
                    <RankedBars
                      label="Training minus cross-validated score by model"
                      mono={false}
                      onSelect={choose}
                      items={gaps.map((row) => ({ key: row.family, label: row.label, value: row.generalization_gap ?? 0, display: signed(row.generalization_gap ?? 0, 3), selected: row === selected }))}
                    />
                  </Section>
                ) : null}
                {timed.length ? (
                  <Section title="Training duration" note="One fit on the training rows" framed>
                    <RankedBars
                      label="Fit time by model"
                      mono={false}
                      onSelect={choose}
                      items={timed.map((row) => ({ key: row.family, label: row.label, value: row.train_ms ?? 0, display: duration(row.train_ms), selected: row === selected }))}
                    />
                  </Section>
                ) : null}
                {inferred.length ? (
                  <Section title="Inference duration" note={`One pass over ${int(inferred[0].inference_rows ?? 0)} held-out rows`} framed>
                    <RankedBars
                      label="Inference time by model"
                      mono={false}
                      onSelect={choose}
                      items={inferred.map((row) => ({ key: row.family, label: row.label, value: row.inference_ms ?? 0, display: duration(row.inference_ms), selected: row === selected }))}
                    />
                  </Section>
                ) : null}
              </div>
              {board.baseline.note ? <p className="text-label text-faint">{namedMetric(board.baseline.note, board.primary_metric)}</p> : null}
              {recommendation ? (
                <Section title="Results on similar datasets"><SimilarDatasets recommendation={recommendation} /></Section>
              ) : null}
            </div>
          }
          detail={selected ? <ModelInspector model={selected} board={board} /> : null}
        />
      </section>

      {run && best ? <TuningPanel run={run} board={board} onSaved={onModels} savedIds={models?.map((one) => one.id) ?? null} /> : null}

      <p className="text-label text-faint">
        {board.reuse ? "Reused from an identical earlier experiment. Originally fitted" : "Fitted"} by Celery workers, up to {board.concurrency.max_observed_overlap} at once,
        in {duration(board.concurrency.wall_clock_ms)}.{" "}
        <a className="text-accent hover:underline" href={sectionHref(datasetId, "execution", suffix)}>Execution details</a>
      </p>
    </>
  );
}

/** How far ahead the selected model is, and whether that is more than its folds vary. */
function verdict(board: Leaderboard, best: ModelRow): string {
  const metric = metricLabel(board.primary_metric);
  if (best.cv_mean == null || board.selection?.basis !== "cv") {
    return `${metric} on the held-out rows. This run has no cross-validated selection, so treat it as a ranking.`;
  }
  const base = `${metric} averaged over ${best.cv_folds} folds.`;
  const next = board.models.filter((row) => row.status === "succeeded" && row !== best && row.cv_mean != null).sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))[0];
  if (!next || next.cv_mean == null) return base;
  const lead = (best.cv_mean - next.cv_mean) * (lowerIsBetter(board.primary_metric) ? -1 : 1);
  if (lead <= 0) return `${base} ${next.label} averages ${score(next.cv_mean, 3)}.`;
  const spread = best.cv_std ?? null;
  return `${base} It leads ${next.label} by ${score(lead, 3)}${
    spread === null ? "" : lead < spread ? `, which is less than its own scores vary between folds (± ${score(spread, 3)})` : `, more than its own scores vary between folds (± ${score(spread, 3)})`
  }.`;
}

/** Fold scores where they were recorded, else the held-out rows by right and wrong. */
function ResultDots({ board, best }: { board: Leaderboard; best: ModelRow }) {
  const strips = board.models
    .filter((row) => row.status === "succeeded" && row.cv_mean != null && row.cv_scores?.length)
    .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
  if (strips.length) {
    return (
      <FoldStrips
        metric={metricLabel(board.primary_metric)}
        rows={strips.map((row) => ({ key: row.family, label: row.label, folds: row.cv_scores ?? [], mean: row.cv_mean ?? 0, lead: row === best }))}
      />
    );
  }
  const matrix = best.metrics?.confusion_matrix as number[][] | undefined;
  if (!matrix) return null;
  const right = matrix.reduce((sum, row, index) => sum + (row[index] ?? 0), 0);
  const all = matrix.flat().reduce((sum, value) => sum + value, 0);
  return (
    <DotField
      unit="held-out row"
      groups={[
        { key: "right", label: "predicted correctly", count: right, tone: "gold" },
        { key: "wrong", label: "wrong", count: all - right, tone: "coral", hollow: true },
      ]}
    />
  );
}

export function Evaluation() {
  const { board, run, datasetId, pinned, job } = useExperiment();
  const { models, reload } = useRunModels(run?.id, job?.completed_at);
  const winner = models?.find((one) => one.kind === "winner");
  const best = bestOf(board);
  const state = useResultsState({ section: "evaluation", needs: "models", ready: board !== null });
  const value = best ? (board?.selection?.basis === "cv" ? best.cv_mean : best.primary_metric_value) : null;
  return (
    <Page
      title="Evaluation"
      headline={!board ? undefined : !best ? "No model finished" : value == null ? best.label : `${best.label} scores ${score(value, 3)}`}
      description={board && run ? (best ? verdict(board, best) : `${capitalise(board.task)} of ${run.target}.`) : undefined}
      visual={board && best ? <ResultDots board={board} best={best} /> : undefined}
      actions={
        board && best ? (
          <>
            {winner ? <ButtonLink variant="primary" href={modelHref(winner.id)}>Use this model</ButtonLink> : null}
            <ButtonLink variant={winner ? "secondary" : "primary"} href={sectionHref(datasetId, "explainability", pinned ? run?.id : null)}>Explain this model</ButtonLink>
          </>
        ) : undefined
      }
      {...state}
    >
      <RunNotice section="evaluation" />
      {board ? <Results key={run?.id} board={board} models={models} onModels={reload} /> : null}
    </Page>
  );
}
