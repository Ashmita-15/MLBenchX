/**
 * What the workers did, or are doing.
 *
 * Every state here comes from a recorded event or from the run and job rows. Work with
 * no measurable progress is shown as indeterminate: there is no percentage and no
 * estimate, because the workers report neither.
 */

import { useEffect, useMemo, useState } from "react";
import type { Run, RunProgressEvent, TrainProgressEvent, TrainingJob } from "../api";
import { PreprocessingReplay } from "../components/PreprocessingReplay";
import { DotField } from "../components/DotField";
import { RunNotice } from "../components/RunNotice";
import { RunPlanButton } from "../components/RunDialog";
import {
  Alert,
  Button,
  ButtonLink,
  Disclosure,
  KeyValues,
  MetricStrip,
  Section,
  Status,
  StatusIcon,
  type StatusKind,
} from "../components/ui";
import { useExperiment } from "../experiment/context";
import { describeChecks } from "../explain/checks";
import { actionLabel, dateTime, duration, int, plural } from "../lib/format";
import { sectionHref } from "../lib/router";
import { namedMetric, technical } from "../lib/wording";
import { Page } from "../shell/AppShell";

type AnyEvent = RunProgressEvent | TrainProgressEvent;
type Stage = { label: string; status: StatusKind; note: string; ms: number | null };

const PREPROCESS_STAGES = ["Read dataset", "Split rows", "Resolve transformations", "Fit and transform", "Run checks", "Write artifacts"];
const TRAIN_STAGES = ["Queue models", "Fit and score models", "Compare with baseline", "Explain the selected model"];

function preprocessStage(event: RunProgressEvent): number | null {
  switch (event.phase) {
    case "repair":
      return 0;
    case "split":
      return 1;
    case "impute":
    case "encode":
    case "derive":
    case "drop":
    case "keep":
      return 2;
    case "fit":
      return 3;
    case "check":
      return 4;
    case "assemble":
      return 5;
    case "verify":
      return event.subject === "output_hash" ? 5 : 4;
    default:
      return event.state === "started" ? 0 : null;
  }
}

function trainStage(event: TrainProgressEvent): number | null {
  switch (event.phase) {
    case "queued":
      return 0;
    case "fit":
    case "score":
      return 1;
    case "assemble":
      // The leaderboard is saved after the explanation, so its closing event is the end
      // of that stage. Counting it here would charge the explanation's time to scoring.
      return event.state === "started" ? 2 : 3;
    case "baseline":
      return 2;
    case "explain":
      return 3;
    default:
      return null;
  }
}

/** Stage states read from the furthest event, then settled by the row's own status. */
function buildStages<E extends AnyEvent>(
  labels: string[],
  events: E[],
  stageOf: (event: E) => number | null,
  status: Run["status"] | null,
  note: (index: number, events: E[]) => string,
): Stage[] {
  const placed = labels.map((_, index) => events.filter((event) => stageOf(event) === index));
  const furthest = placed.reduce((last, group, index) => (group.length ? index : last), -1);
  // Nothing precedes the first event, so a stage made of that event alone has no duration.
  let previousEnd = events[0]?.at ?? null;
  return labels.map((label, index) => {
    const group = placed[index];
    const end = group.at(-1)?.at ?? null;
    const ms = end !== null && previousEnd !== null && group.at(-1) !== events[0] ? Math.max(0, (end - previousEnd) * 1000) : null;
    if (end !== null) previousEnd = end;
    let kind: StatusKind;
    if (status === "succeeded") kind = "done";
    else if (index < furthest) kind = "done";
    else if (index === furthest) kind = status === "failed" ? "failed" : "running";
    else if (furthest === -1 && index === 0 && status === "failed") kind = "failed";
    else kind = status === "failed" || status === null ? "idle" : "queued";
    return { label, status: kind, note: group.length ? note(index, group) : "", ms };
  });
}

/** First event to last, which is what the stage times add up to. The server's own figure
 *  stops before files are written. */
function span(events: AnyEvent[]): number | null {
  const first = events[0]?.at;
  const last = events.at(-1)?.at;
  return first === undefined || last === undefined || events.length < 2 ? null : (last - first) * 1000;
}

const EXECUTORS: Record<string, string> = { celery: "Celery", ThreadPoolExecutor: "Threads", threads: "Threads" };

const STATE_WORDS: Record<StatusKind, string> = {
  done: "Completed",
  running: "In progress",
  queued: "Waiting",
  failed: "Failed",
  warning: "Warning",
  idle: "Not started",
};

function Timeline({ stages }: { stages: Stage[] }) {
  return (
    <ol>
      {stages.map((stage, index) => (
        <li key={stage.label} className="relative flex gap-3 pb-5 last:pb-0">
          {index < stages.length - 1 ? <span className="absolute top-5 bottom-0 left-[8px] w-px bg-line-strong" aria-hidden /> : null}
          <span className="relative mt-[3px] shrink-0 bg-panel"><StatusIcon kind={stage.status} /></span>
          <div className="min-w-0 flex-1">
            <p className="flex items-baseline justify-between gap-3 text-table">
              <span className={stage.status === "queued" || stage.status === "idle" ? "text-muted" : "font-medium"}>{stage.label}</span>
              <span className="tnum shrink-0 text-label text-faint">
                {stage.status === "done" && stage.ms !== null ? duration(stage.ms) : STATE_WORDS[stage.status]}
              </span>
            </p>
            {stage.note ? <p className="text-label text-muted">{stage.note}</p> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------------------------
// Model fits
// ---------------------------------------------------------------------------------

type Fit = { family: string; label: string; start: number | null; end: number | null; ms: number | null; status: StatusKind; reason: string };

function readFits(events: TrainProgressEvent[], job: TrainingJob | null): Fit[] {
  const queued = events.find((event) => event.phase === "queued");
  const labels = (queued?.evidence.labels ?? {}) as Record<string, string>;
  const families = (queued?.evidence.families ?? []) as string[];
  return families.map((family) => {
    const begun = events.find((event) => event.phase === "fit" && event.subject === family);
    const scored = events.find((event) => event.phase === "score" && event.subject === family);
    const evidence = scored?.evidence ?? {};
    const failed = scored?.state === "failed" || evidence.status === "failed";
    const skipped = scored?.state === "skipped" || evidence.status === "skipped";
    const stopped = job?.status === "failed" || job?.status === "succeeded";
    return {
      family,
      label: labels[family] ?? family,
      start: typeof evidence.started === "number" ? evidence.started : (begun?.at ?? null),
      end: typeof evidence.finished === "number" ? evidence.finished : null,
      ms: typeof evidence.train_ms === "number" ? evidence.train_ms : null,
      status: failed ? "failed" : skipped ? "warning" : scored ? "done" : stopped ? "idle" : begun ? "running" : "queued",
      reason: failed || skipped ? (scored?.fact ?? "") : "",
    };
  });
}

/** When each family was fitted, on one shared clock. The overlap is the concurrency. */
function FitTimeline({ fits }: { fits: Fit[] }) {
  const starts = fits.flatMap((fit) => (fit.start === null ? [] : [fit.start]));
  const ends = fits.flatMap((fit) => (fit.end === null ? [] : [fit.end]));
  const zero = starts.length ? Math.min(...starts) : 0;
  const span = Math.max(ends.length ? Math.max(...ends) - zero : 0, 0.001);
  const live = fits.some((fit) => fit.status === "running" || fit.status === "queued");
  const ordered = [...fits].sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity));
  return (
    <div>
      <ul className="space-y-2.5">
        {ordered.map((fit) => (
          <li key={fit.family}>
            <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] items-center gap-x-3 gap-y-1 text-body sm:grid-cols-[11rem_minmax(0,1fr)_5.5rem]">
              <span className="truncate" title={fit.label}>{fit.label}</span>
              <span className="relative h-6 rounded-[4px] bg-subtle max-sm:order-last max-sm:col-span-2">
                {fit.start !== null && fit.end !== null ? (
                  <span
                    title={`${fit.label}: started ${duration((fit.start - zero) * 1000)}, fitted in ${duration(fit.ms)}`}
                    className="absolute inset-y-0 min-w-1 rounded-[4px] bg-series-1"
                    style={{ left: `${((fit.start - zero) / span) * 100}%`, width: `${((fit.end - fit.start) / span) * 100}%` }}
                  />
                ) : fit.status === "running" ? (
                  <span className="indeterminate absolute inset-0 overflow-hidden rounded-[3px]" />
                ) : null}
              </span>
              <span className="tnum text-right">
                {fit.status === "done" ? duration(fit.ms) : <span className={fit.status === "failed" ? "text-danger" : "text-faint"}>{fit.status === "warning" ? "Skipped" : STATE_WORDS[fit.status]}</span>}
              </span>
            </div>
            {fit.reason ? <p className="mt-0.5 text-label text-danger">{fit.reason}</p> : null}
          </li>
        ))}
      </ul>
      {ends.length && !live ? (
        <p className="tnum mt-1.5 grid gap-3 text-label text-faint sm:grid-cols-[11rem_minmax(0,1fr)_5.5rem]">
          <span className="max-sm:hidden" />
          <span className="flex justify-between"><span>0</span><span>{duration(span * 1000)}</span></span>
          <span className="text-right max-sm:hidden">Fit time</span>
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------

export function Execution() {
  const {
    datasetId, plan, run, runs, job, events, trainEvents, timeline, loadTimeline, activity, activityError, resultsLoading,
    board, reuse, train, pinned,
  } = useExperiment();
  const [replay, setReplay] = useState(false);
  useEffect(loadTimeline, [loadTimeline]);
  useEffect(() => setReplay(false), [run?.id]);

  const stages = useMemo(
    () =>
      buildStages(PREPROCESS_STAGES, events, preprocessStage, run?.status ?? (activity === "running" ? "queued" : null), (index, group) => {
        const last = group.at(-1);
        if (index === 2) {
          const { done, total } = last?.progress ?? { done: group.length, total: group.length };
          return `${done} of ${plural(total, "column")}`;
        }
        if (index === 5) {
          const written = group.filter((event) => event.phase === "assemble").length;
          return `${plural(written, "file")} written`;
        }
        return technical(last?.fact ?? "");
      }),
    [activity, events, run?.status],
  );
  const metric = board?.primary_metric ?? "f1_macro";
  const fits = useMemo(() => readFits(trainEvents, job), [job, trainEvents]);
  const reused = trainEvents.find((event) => event.phase === "reuse");
  const trainStages = useMemo(
    () =>
      buildStages(TRAIN_STAGES, trainEvents, trainStage, job?.status ?? null, (index, group) => {
        if (index === 1) {
          const reported = group.filter((event) => event.phase === "score").length;
          return `${reported} of ${plural(fits.length, "model")} reported`;
        }
        if (index === 0) return "";
        // The last explanation event is the one that says what was done.
        const told = group.filter((event) => event.phase === (index === 2 ? "baseline" : "explain")).at(-1);
        return namedMetric(told?.fact ?? "", metric);
      }),
    [fits.length, job?.status, metric, trainEvents],
  );
  const columnEvents = events.filter((event) => preprocessStage(event) === 2);
  const offset = events[0]?.at ?? 0;
  const busy = activity !== "idle";
  const concurrency = board?.concurrency;

  const header = (
    <>
      {run?.status === "succeeded" && !busy && !board ? (
        <Button variant="primary" onClick={() => void train()}>
          {job?.status === "failed" ? "Retry training" : "Train models"}
        </Button>
      ) : null}
      {board && !busy ? (
        <ButtonLink variant="primary" href={sectionHref(datasetId, "evaluation", pinned ? run?.id : null)}>Open evaluation</ButtonLink>
      ) : null}
      {plan.data ? <RunPlanButton variant={run?.status === "succeeded" ? "secondary" : "primary"} /> : null}
    </>
  );

  const scored = fits.filter((fit) => fit.status !== "running" && fit.status !== "queued").length;
  const done = fits.filter((fit) => fit.status === "done").length;
  const headline =
    activity === "training"
      ? fits.length ? `Training, ${scored} of ${fits.length} models finished` : "Training is starting"
      : activity === "running"
        ? run?.status === "running" ? "Preparing the data" : "Waiting for a worker"
        : run?.status === "failed"
          ? "Preprocessing failed"
          : job?.status === "failed"
            ? "Training failed"
            : board?.reuse
              ? "Reused an identical experiment"
              : board
                ? `${plural(done || board.models.filter((row) => row.status === "succeeded").length, "model")} trained in ${duration(board.concurrency.wall_clock_ms)}`
                : run?.status === "succeeded"
                  ? "The data is ready to train on"
                  : undefined;

  if (!run && !busy) {
    const loading = plan.loading || resultsLoading;
    return (
      <Page
        title="Execution"
        headline={
          activityError ? "The run could not be started"
          : loading ? "Reading runs"
          : plan.data ? `Plan v${plan.data.version} has not been run` : "No plan to run yet"
        }
        description={
          activityError ??
          (loading ? undefined
          : plan.data ? "Running it prepares the full dataset on a background worker and records every step."
          : "A plan is generated once a target variable is selected.")
        }
        actions={
          plan.data ? (
            <>
              <RunPlanButton />
              {runs.length ? <ButtonLink href={sectionHref(datasetId, "history")}>Open experiment history</ButtonLink> : null}
            </>
          ) : loading ? undefined : (
            <ButtonLink variant="primary" href={sectionHref(datasetId, "target")}>Select target variable</ButtonLink>
          )
        }
        fill
      />
    );
  }

  return (
    <Page
      title="Execution"
      headline={headline}
      description={run ? `Plan v${run.plan_version}, started ${dateTime(run.created_at)}` : "Queuing the run"}
      visual={
        fits.length ? (
          <>
            <FitTimeline fits={fits} />
            <p className="mt-4 text-label text-field-soft">When each model family was fitted, measured from the start of the first fit.</p>
          </>
        ) : run?.status === "succeeded" ? (
          <DotField
            unit="row"
            groups={[
              { key: "train", label: "training rows", count: run.split.train_rows, tone: "gold" },
              { key: "test", label: "held out", count: run.split.test_rows, tone: "white", hollow: true },
            ]}
          />
        ) : undefined
      }
      actions={header}
    >
      <RunNotice section="execution" />
      {activityError ? <Alert tone="danger" title="Execution stopped">{activityError}</Alert> : null}
      {run?.status === "failed" ? (
        <Alert tone="danger" title="Preprocessing failed" action={<ButtonLink size="sm" href={sectionHref(datasetId, "preprocessing")}>Review the plan</ButtonLink>}>
          {run.error?.message ?? "The run failed without reporting a reason."}
        </Alert>
      ) : null}
      {job?.status === "failed" && !activityError && !busy ? (
        <Alert tone="danger" title="Training failed">{job.error?.message ?? "The job failed without reporting a reason."}</Alert>
      ) : null}
      {(run?.warnings ?? []).map((warning) => (
        <Alert key={warning.message} tone={warning.severity === "critical" ? "danger" : warning.severity} title={technical(warning.message)}>
          {warning.suggestion ? technical(warning.suggestion) : null}
        </Alert>
      ))}
      {reuse?.available && !board && !busy ? (
        <Alert
          tone="info"
          title="An identical experiment has already been trained"
          action={<Button size="sm" onClick={() => void train({ force: true })}>Train again anyway</Button>}
        >
          Training returns the stored result{reuse.source_filename ? ` from ${reuse.source_filename}` : ""}, which originally
          took {duration(reuse.original_training_ms)}.
        </Alert>
      ) : null}
      {board?.reuse ? (
        <Alert
          tone="info"
          title="These models were not refitted"
          action={busy ? undefined : <Button size="sm" onClick={() => void train({ force: true })}>Train again anyway</Button>}
        >
          The results come from an identical experiment on {board.reuse.source_filename}
          {board.reuse.first_trained_at ? `, first trained ${dateTime(board.reuse.first_trained_at)}` : ""}.
        </Alert>
      ) : null}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Section
          title="Preprocessing"
          framed
          aside={run ? <Status kind={run.status === "succeeded" ? "done" : run.status}>{run.status === "succeeded" ? `Completed in ${duration(span(events) ?? run.duration_ms)}` : STATE_WORDS[run.status === "queued" || run.status === "running" || run.status === "failed" ? run.status : "done"]}</Status> : <Status kind="queued">Waiting for a worker</Status>}
        >
          <Timeline stages={stages} />
        </Section>
        <Section
          title="Training"
          framed
          aside={
            job ? (
              <Status kind={job.status === "succeeded" ? "done" : job.status}>
                {job.status === "succeeded" ? `Completed in ${duration(span(trainEvents) ?? job.duration_ms)}` : job.status === "failed" ? "Failed" : job.status === "running" ? "In progress" : "Waiting for a worker"}
              </Status>
            ) : null
          }
        >
          {reused ? (
            <p className="text-table text-muted">{reused.fact}</p>
          ) : job ? (
            <Timeline stages={trainStages} />
          ) : board ? (
            <p className="text-table text-muted">Models were trained for this run, but no job record is stored for it.</p>
          ) : (
            <p className="text-table text-muted">
              {run?.status === "succeeded" ? "Not started. The prepared data is ready for training." : "Starts after preprocessing succeeds."}
            </p>
          )}
        </Section>
      </div>
      {timeline === "missing" ? (
        <p className="text-label text-faint">
          The step-by-step record of this run is no longer stored, so stage times and replay are not available. Its results and files are.
        </p>
      ) : null}
      {busy ? (
        <p className="text-label text-faint">
          Stages update as the workers report them. The workers do not report a percentage or a remaining time.
        </p>
      ) : null}

      {concurrency ? (
        <MetricStrip
          items={[
            { label: "Executor", value: EXECUTORS[concurrency.executor] ?? concurrency.executor },
            { label: "Configured workers", value: concurrency.workers, note: `${concurrency.threads_per_model} thread per model` },
            { label: "Peak concurrent fits", value: concurrency.max_observed_overlap, note: "Observed" },
            { label: "Wall clock", value: duration(concurrency.wall_clock_ms), note: "Recorded by the job" },
            { label: "Fit window", value: duration(concurrency.fit_window_ms), note: concurrency.overhead_ms == null ? "Not recorded" : `${duration(concurrency.overhead_ms)} overhead` },
            { label: "Summed fit time", value: duration(concurrency.summed_model_ms) },
            { label: "Speedup", value: concurrency.speedup_vs_serial === null ? "–" : `${concurrency.speedup_vs_serial.toFixed(2)}×`, note: "Summed fits over fit window" },
          ]}
        />
      ) : null}

      {run?.status === "succeeded" ? (
        <Section title="Checks on the prepared data">
          <div className="panel divide-y divide-line">
            {describeChecks(run).map((check) => (
              <div key={check.key} className="grid gap-x-6 gap-y-1 px-5 py-5 md:px-7 md:grid-cols-[15rem_minmax(0,1fr)]">
                <p className="flex items-start gap-2 text-table font-medium">
                  <span className="mt-[3px]"><StatusIcon kind={check.tone === "good" ? "done" : check.tone === "warn" ? "warning" : "idle"} /></span>
                  {check.title}
                </p>
                <div className="text-table text-muted">
                  <p className="text-text">{check.verdict}</p>
                  {check.detail.map((line) => <p key={line}>{line}</p>)}
                  {check.note ? <p className="mt-1 text-label text-faint">{check.note}</p> : null}
                </div>
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      {columnEvents.length ? (
        <Section title="Column transformations" note="In the order the worker recorded them">
          <div className="max-h-[26rem] overflow-auto" data-scroll tabIndex={0} role="region" aria-label="Column transformations">
            <table className="table table-sticky">
              <thead><tr><th scope="col">Column</th><th scope="col">Step</th><th scope="col">Recorded reason</th></tr></thead>
              <tbody>
                {columnEvents.map((event) => (
                  <tr key={event.seq}>
                    <td className="font-mono whitespace-nowrap">{event.subject}</td>
                    <td className="whitespace-nowrap">{event.phase === "keep" ? "Keep" : event.phase === "drop" ? "Drop" : event.phase === "impute" ? "Impute" : event.phase === "encode" ? "Encode" : actionLabel(event.phase)}</td>
                    <td className="min-w-72 text-muted">{technical(event.fact)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      ) : null}

      {run?.status === "succeeded" && run.artifacts.includes("log") ? (
        <Section
          title="Preprocessing replay"
          note="The finished run, step by step, from its stored log. The pace is for reading and does not reflect how long the work took."
          aside={<Button size="sm" onClick={() => setReplay(!replay)}>{replay ? "Close replay" : "Open replay"}</Button>}
          framed
        >
          {replay ? <PreprocessingReplay runId={run.id} /> : null}
        </Section>
      ) : null}

      {run ? (
        <Disclosure summary="Technical details and event log">
          <KeyValues
            columns={2}
            items={[
              { label: "Run ID", value: <span className="font-mono text-label break-all">{run.id}</span> },
              { label: "Training job ID", value: <span className="font-mono text-label break-all">{job?.id ?? "–"}</span> },
              { label: "Output hash", value: <span className="font-mono text-label break-all">{run.output_hash ?? "–"}</span> },
              { label: "Broker task ID", value: <span className="font-mono text-label break-all">{job?.dispatch_id ?? "–"}</span> },
              { label: "Seed", value: run.split.seed },
              { label: "Rows", value: `${int(run.split.train_rows)} training, ${int(run.split.test_rows)} held out` },
            ]}
          />
          <div className="mt-3 max-h-96 overflow-auto" data-scroll tabIndex={0} role="region" aria-label="Event log">
            <table className="table table-sticky font-mono">
              <thead><tr><th scope="col" className="num">Offset</th><th scope="col">Phase</th><th scope="col">State</th><th scope="col">Event</th></tr></thead>
              <tbody>
                {[...events, ...trainEvents].map((event) => (
                  <tr key={`${event.scope}-${event.seq}`}>
                    <td className="num text-faint">{event.scope === "train" ? `+${duration((event.at - (trainEvents[0]?.at ?? event.at)) * 1000)}` : `+${duration((event.at - offset) * 1000)}`}</td>
                    <td>{event.scope === "train" ? "train/" : ""}{event.phase}</td>
                    <td>{event.state}</td>
                    <td className="min-w-96">{technical(event.fact)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Disclosure>
      ) : null}
    </Page>
  );
}
