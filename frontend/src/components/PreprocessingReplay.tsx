/**
 * A walkthrough of a finished preprocessing run, from its own `log.json`.
 *
 * It is paced for reading, not by the work, so it is called a replay and has transport
 * controls instead of a progress bar. Every sentence is the server's recorded reason and
 * nothing is drawn that has no record behind it. With reduced motion it opens fully
 * revealed and does not autoplay.
 */

import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type LogRecord } from "../api";
import { actionLabel, int } from "../lib/format";
import { technical } from "../lib/wording";
import { Alert, Badge, Button, IconButton, Loading, StatusIcon } from "./ui";

const SCENE_MS = 3200;
const COLUMN_STEP_MS = 70;
const COLUMNS_MAX_MS = 5200;
const ALL = Number.MAX_SAFE_INTEGER;

const STAGES = [
  ["prepare", "Row repair"],
  ["split", "Train/held-out split"],
  ["columns", "Column transformations"],
  ["fit", "Fit and transform"],
  ["checks", "Checks"],
  ["verify", "Verification"],
] as const;

function SplitBar({ train, test }: { train: number; test: number }) {
  const total = Math.max(train + test, 1);
  return (
    <div className="max-w-xl">
      <div className="flex h-6 gap-0.5" aria-hidden>
        <div className="rounded-l-[3px] bg-series-1" style={{ width: `${(train / total) * 100}%` }} />
        <div className="flex-1 rounded-r-[3px] bg-series-3" />
      </div>
      <p className="tnum mt-1.5 flex justify-between text-table">
        <span>Training: {int(train)} rows</span>
        <span>Held out: {int(test)} rows</span>
      </p>
    </div>
  );
}

function ColumnSteps({ records, revealed }: { records: LogRecord[]; revealed: number }) {
  const current = records[Math.min(revealed, records.length) - 1];
  return (
    <div>
      <ul className="flex flex-wrap gap-1.5">
        {records.map((record, index) => (
          <li
            key={record.seq}
            className={`rounded-[4px] border px-2 py-0.5 font-mono text-label ${
              index === Math.min(revealed, records.length) - 1
                ? "border-accent bg-accent-surface text-accent"
                : index < revealed
                  ? `border-line-strong ${record.action === "drop" ? "text-faint line-through" : "text-text"}`
                  : "border-line text-faint"
            }`}
          >
            {record.column || record.step}
          </li>
        ))}
      </ul>
      {current ? (
        <div className="mt-4 max-w-3xl">
          <p className="flex flex-wrap items-center gap-2 text-table">
            <span className="font-mono font-medium">{current.column}</span>
            <span className="text-muted">{actionLabel(current.action)}</span>
            {current.overridden ? <Badge tone="accent">Override</Badge> : null}
          </p>
          <p className="mt-1 text-table text-muted">{technical(current.reason)}</p>
        </div>
      ) : null}
      <p className="tnum mt-3 text-label text-faint">
        {Math.min(revealed, records.length)} of {records.length} columns
      </p>
    </div>
  );
}

export function PreprocessingReplay({ runId }: { runId: string }) {
  const [log, setLog] = useState<LogRecord[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Decides the initial state only: Play still works for someone who presses it.
  const [reduced] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(!reduced);
  const [revealed, setRevealed] = useState(reduced ? ALL : 0);

  useEffect(() => {
    let live = true;
    api
      .readLog(runId)
      .then((records) => live && setLog(records))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [runId]);

  const scenes = useMemo(
    () =>
      STAGES.map(([id, label]) => ({ id, label, records: (log ?? []).filter((entry) => entry.stage === id) }))
        // A stage with no record did not happen, so it is not drawn.
        .filter((scene) => scene.records.length > 0),
    [log],
  );
  const scene = scenes[index];
  const columnCount = scene?.id === "columns" ? scene.records.length : 0;

  useEffect(() => {
    if (!playing || !columnCount) return;
    const step = Math.min(Math.max(COLUMN_STEP_MS, COLUMNS_MAX_MS / columnCount), 600);
    const timer = setInterval(() => setRevealed((now) => Math.min(now + 1, columnCount)), step);
    return () => clearInterval(timer);
  }, [playing, columnCount]);

  useEffect(() => {
    if (!playing || !scenes.length || (columnCount && revealed < columnCount)) return;
    const timer = setTimeout(() => {
      if (index >= scenes.length - 1) setPlaying(false);
      else setIndex(index + 1);
    }, SCENE_MS);
    return () => clearTimeout(timer);
  }, [playing, index, scenes.length, revealed, columnCount]);

  const goto = useCallback((next: number) => {
    setIndex(next);
    setRevealed(ALL);
    setPlaying(false);
  }, []);

  if (failed) return <Alert tone="neutral">This run's step log is no longer stored, so it cannot be replayed.</Alert>;
  if (!log) return <Loading>Reading the step log</Loading>;
  if (!scene) return <p className="text-table text-muted">This run recorded no steps.</p>;
  const first = scene.records[0];

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          onClick={() => {
            if (!playing && index >= scenes.length - 1) {
              setIndex(0);
              setRevealed(0);
            }
            setPlaying(!playing);
          }}
        >
          {playing ? <Pause size={13} aria-hidden /> : <Play size={13} aria-hidden />} {playing ? "Pause" : "Play"}
        </Button>
        <IconButton label="Previous step" disabled={index === 0} onClick={() => goto(index - 1)}>
          <ChevronLeft size={15} aria-hidden />
        </IconButton>
        <IconButton label="Next step" disabled={index >= scenes.length - 1} onClick={() => goto(index + 1)}>
          <ChevronRight size={15} aria-hidden />
        </IconButton>
        <ol className="flex flex-wrap gap-x-1 gap-y-1">
          {scenes.map((one, position) => (
            <li key={one.id}>
              <button
                type="button"
                aria-current={position === index ? "step" : undefined}
                onClick={() => goto(position)}
                className={`h-7 rounded-control px-2 text-label ${
                  position === index ? "bg-accent-surface font-medium text-accent" : "text-muted hover:bg-subtle"
                }`}
              >
                {one.label}
              </button>
            </li>
          ))}
        </ol>
      </div>
      <div className="mt-4 min-h-44">
        {scene.id === "columns" ? (
          <ColumnSteps records={scene.records} revealed={revealed} />
        ) : (
          <div className="space-y-4">
            {scene.id === "split" ? (
              <SplitBar train={Number(first.after.train_rows ?? 0)} test={Number(first.after.test_rows ?? 0)} />
            ) : null}
            {scene.id === "fit" ? (
              <p className="tnum text-section font-semibold">
                {String(first.before.columns ?? "–")} input columns → {String(first.after.columns ?? "–")} features
              </p>
            ) : null}
            <ul className="max-w-3xl space-y-2">
              {scene.records.map((record) => (
                <li key={record.seq} className="flex gap-2 text-table text-muted">
                  <span className="mt-0.5 shrink-0">
                    <StatusIcon kind={record.severity === "info" ? "done" : "warning"} />
                  </span>
                  <span>{technical(record.reason)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
