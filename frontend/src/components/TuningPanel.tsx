/** Looking for better settings for one model family, and saying so when there are none. */

import { useCallback, useEffect, useRef, useState } from "react";
import { api, watchTrainingJob, type Leaderboard, type ModelRow, type Run, type TuningJob, type TuningList, type TuningTry } from "../api";
import { dateTime, duration, metricLabel, plural, score, signed } from "../lib/format";
import { bestOf } from "../lib/models";
import { modelHref } from "../lib/router";
import { TuningTries } from "./charts";
import { Alert, Button, ButtonLink, Disclosure, Loading, Section, Segmented, Select, Spinner } from "./ui";

const POLL_MS = 3000;
const active = (job: TuningJob | null | undefined) => job?.status === "queued" || job?.status === "running";

const shown = (value: unknown): string =>
  value === null || value === undefined ? "none" : typeof value === "number" ? String(Number(value.toPrecision(4))) : String(value);

function Settings({ current, best }: { current: TuningTry; best: TuningTry }) {
  return (
    <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Settings before and after">
      <table className="table">
        <thead><tr><th scope="col">Setting</th><th scope="col" className="num">Before</th><th scope="col" className="num">After</th></tr></thead>
        <tbody>
          {Object.entries(best.settings).map(([name, value]) => {
            const before = shown(current.settings[name]);
            const after = shown(value);
            return (
              <tr key={name}>
                <th scope="row" className="font-mono text-[14px] font-normal">{name}</th>
                <td className="num text-muted">{before}</td>
                <td className={`num ${before === after ? "text-muted" : "font-semibold"}`}>{after}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Tries({ tries }: { tries: TuningTry[] }) {
  return (
    <Disclosure summary={`Every try, as a table (${tries.length})`}>
      <div className="max-h-80 overflow-auto" data-scroll tabIndex={0} role="region" aria-label="Every try">
        <table className="table table-sticky">
          <thead><tr><th scope="col" className="num">Try</th><th scope="col" className="num">CV mean</th><th scope="col" className="num">CV SD</th><th scope="col">Settings</th></tr></thead>
          <tbody>
            {tries.map((one) => (
              <tr key={one.trial}>
                <td className="num">{one.trial}</td>
                <td className="num">{score(one.cv_mean)}</td>
                <td className="num text-muted">{score(one.cv_std)}</td>
                <td className="font-mono text-label">{Object.entries(one.settings).map(([name, value]) => `${name}=${shown(value)}`).join(", ")}{one.current ? " (current)" : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Disclosure>
  );
}

function Outcome({ job, savedIds, winner }: { job: TuningJob; savedIds: string[] | null; winner: ModelRow | undefined }) {
  const { result } = job;
  if (job.status === "failed") return <Alert tone="danger" title="Tuning did not finish">{job.error?.message ?? "It stopped without giving a reason."}</Alert>;
  if (!result.best || !result.current || !result.metric || !result.trials) return null;
  const metric = metricLabel(result.metric);
  const held = (from: Record<string, unknown> | null | undefined) => (typeof from?.[result.metric as string] === "number" ? (from[result.metric as string] as number) : null);
  const [before, after] = [held(result.current_metrics), held(result.tuned_metrics)];
  const worse = before !== null && after !== null && after < before;
  const rows = [
    { label: `${metric}, CV mean`, before: result.current.cv_mean, after: result.best.cv_mean },
    { label: `${metric}, held-out`, before, after },
  ];
  return (
    <div className="space-y-6">
      <div>
        <h3 className="font-display text-section font-semibold">{result.improved ? `Better settings for ${result.label}` : `Keep the settings ${result.label} has`}</h3>
        <p className="mt-1 max-w-[80ch] text-body text-muted">{result.verdict}</p>
        {winner?.cv_mean != null && winner.family !== result.family && result.best.cv_mean != null && result.improved ? (
          <p className="mt-2 max-w-[80ch] text-body font-medium">
            {result.best.cv_mean > winner.cv_mean
              ? `That puts it ahead of ${winner.label}, the model selected for this run, at ${score(winner.cv_mean)} in cross-validation. ${winner.label} has not been tuned, so the comparison favours this one.`
              : `It is still behind ${winner.label}, the model selected for this run, at ${score(winner.cv_mean)} in cross-validation.`}
          </p>
        ) : null}
        {worse ? (
          <p className="mt-2 max-w-[80ch] text-body font-medium text-warn">
            The held-out rows disagree: the tuned model does worse on them. Prefer the original unless you have a reason not to.
          </p>
        ) : null}
      </div>
      {result.improved ? (
        <div className="grid gap-x-12 gap-y-6 xl:grid-cols-2">
          <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Scores before and after">
            <table className="table">
              <thead><tr><th scope="col">Score</th><th scope="col" className="num">Before</th><th scope="col" className="num">After</th><th scope="col" className="num">Change</th></tr></thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.label}>
                    <th scope="row" className="font-normal">{row.label}</th>
                    <td className="num text-muted">{score(row.before)}</td>
                    <td className="num font-semibold">{score(row.after)}</td>
                    <td className="num">{row.before == null || row.after == null ? "–" : signed(row.after - row.before, 4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 max-w-[70ch] text-label text-faint">
              The CV figure is the best of {result.trials.length} tries, so luck flatters it a little. The held-out rows took no part in the choice and are the fairer guide.
            </p>
          </div>
          <Settings current={result.current} best={result.best} />
        </div>
      ) : null}
      {result.model_id ? (
        savedIds && !savedIds.includes(result.model_id) ? (
          <p className="text-table text-muted">The model this made has since been deleted or replaced.</p>
        ) : (
          <ButtonLink variant="primary" href={modelHref(result.model_id)}>Use the tuned model</ButtonLink>
        )
      ) : null}
      <TuningTries
        metric={metric}
        current={result.current.cv_mean}
        best={result.best.trial}
        points={result.trials.flatMap((one) => (one.cv_mean === null ? [] : [{ trial: one.trial, score: one.cv_mean }]))}
      />
      <Tries tries={result.trials} />
      <p className="text-label text-faint">
        {plural(result.trials.length, "try", "tries")} in {duration((result.seconds ?? 0) * 1000)}, finished {dateTime(job.completed_at)}.{" "}
        {result.stopped === "time" ? "It stopped when the time ran out." : result.stopped === "exhausted" ? "It stopped because there was nothing new left to try." : "It stopped at the most tries allowed."}
      </p>
    </div>
  );
}

function Running({ job, tries, metric, reached }: { job: TuningJob; tries: TuningTry[]; metric: string; reached: string | null }) {
  const scored = tries.flatMap((one) => (one.cv_mean === null ? [] : [{ trial: one.trial, score: one.cv_mean }]));
  const best = scored.reduce<{ trial: number; score: number } | null>((top, one) => (top && top.score >= one.score ? top : one), null);
  return (
    <div className="space-y-5">
      <p role="status" className="flex items-center gap-2 text-body font-medium">
        <Spinner />
        {reached ??
          (tries.length
            ? `${plural(tries.length, "try", "tries")} done. Best so far ${score(best?.score, 4)}.`
            : job.status === "queued" ? "Waiting for a worker to start." : `Scoring the settings ${job.options.label} has now.`)}
      </p>
      <p className="text-table text-muted">
        It stops after {duration(job.options.seconds * 1000).replace(" 0 s", "")} or {job.options.most} tries. You can leave this page and come back.
      </p>
      <TuningTries metric={metric} points={scored} current={scored[0]?.score ?? null} best={best?.trial ?? null} />
    </div>
  );
}

export function TuningPanel({ run, board, onSaved, savedIds }: { run: Run; board: Leaderboard; onSaved: () => void; savedIds: string[] | null }) {
  const [list, setList] = useState<TuningList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const fitted = board.models.filter((row) => row.status === "succeeded").sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
  const [family, setFamily] = useState(board.best_family ?? fitted[0]?.family ?? "");
  const [effort, setEffort] = useState("quick");
  const [opened, setOpened] = useState<string | null>(null);
  const [tries, setTries] = useState<TuningTry[]>([]);
  const [reached, setReached] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api
        .listTuning(run.id)
        .then(setList)
        .catch((caught) => setError(caught instanceof Error ? caught.message : "Earlier tuning could not be read.")),
    [run.id],
  );
  useEffect(() => void load(), [load]);

  const working = list?.jobs.find(active) ?? null;
  const workingId = working?.id ?? null;
  const saved = useRef(onSaved);
  useEffect(() => {
    saved.current = onSaved;
  }, [onSaved]);

  // The stream narrates and the job row decides, so a dropped connection is not mistaken
  // for a finished search.
  useEffect(() => {
    if (!workingId) return;
    let live = true;
    setTries([]);
    setReached(null);
    const finish = async () => {
      if (!live) return;
      const now = await api.readTuning(workingId).catch(() => null);
      if (!live || !now) return;
      if (active(now)) {
        setList((all) => (all ? { ...all, jobs: all.jobs.map((one) => (one.id === now.id ? now : one)) } : all));
        return;
      }
      setOpened(now.id);
      await load();
      saved.current();
    };
    const stop = watchTrainingJob(workingId, {
      onEvent: (event) => {
        if (!live) return;
        if (event.phase === "tune" && event.state === "finished") {
          const one = event.evidence as unknown as TuningTry;
          setTries((all) => (all.some((other) => other.trial === one.trial) ? all : [...all, one]));
        } else if (event.phase === "score" || event.phase === "explain") {
          setReached(event.fact);
        }
      },
      onDone: () => void finish(),
    });
    const timer = window.setInterval(() => void finish(), POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
      stop();
    };
  }, [workingId, load]);

  const finished = list?.jobs.filter((one) => !active(one)) ?? [];
  const viewing = finished.find((one) => one.id === opened) ?? finished[0];
  const metric = metricLabel(board.primary_metric);

  return (
    <Section
      title="Look for better settings"
      note="All six models were compared with one fixed set of settings each. This tries others for the model you choose, on the same training folds, and keeps a new model only if it is clearly better."
      className="scroll-mt-24"
    >
      <div id="tuning" className="space-y-8">
        {working ? (
          <div className="panel p-5 md:p-7"><Running job={working} tries={tries} metric={metric} reached={reached} /></div>
        ) : (
          <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
            <div>
              <p className="mb-1.5 text-table font-semibold">Model</p>
              <Select label="Model to tune" value={family} onChange={setFamily} options={fitted.map((row) => ({ value: row.family, label: row.label }))} />
            </div>
            <div>
              <p className="mb-1.5 text-table font-semibold">Time to spend, at most</p>
              <Segmented
                label="Time to spend, at most"
                value={effort}
                onChange={setEffort}
                options={Object.entries(list?.efforts ?? {}).map(([key, seconds]) => ({ value: key, label: `${Math.max(1, Math.round(seconds / 60))} min` }))}
              />
            </div>
            <Button
              variant="primary"
              className="sm:mt-[30px]"
              disabled={!list || !family || starting}
              onClick={async () => {
                setStarting(true);
                setError(null);
                try {
                  const job = await api.startTuning(run.id, family, effort);
                  setList((all) => (all ? { ...all, jobs: [job, ...all.jobs] } : all));
                  if (!active(job)) {
                    setOpened(job.id);
                    onSaved();
                  }
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : "Tuning could not be started.");
                } finally {
                  setStarting(false);
                }
              }}
            >
              {starting ? <Spinner /> : null} Start tuning
            </Button>
          </div>
        )}
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {!list && !error ? <Loading>Reading earlier tuning</Loading> : null}
        {finished.length > 1 ? (
          <Select
            label="Tuning result"
            value={viewing?.id ?? ""}
            onChange={setOpened}
            options={finished.map((one) => ({ value: one.id, label: `${one.options.label}, ${dateTime(one.created_at)}: ${one.status === "failed" ? "stopped" : one.result.improved ? "better settings found" : "kept as it was"}` }))}
          />
        ) : null}
        {viewing && !working ? <Outcome key={viewing.id} job={viewing} savedIds={savedIds} winner={bestOf(board)} /> : null}
      </div>
    </Section>
  );
}
