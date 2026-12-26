/**
 * What this plan does to the dataset's health, on the plan review screen.
 *
 * The screen already answers "what happens to each column". This answers the question a
 * reader asks straight after: **"is the result actually better?"** — and it answers it
 * with a number that moves when they change a dropdown, because a quality score nobody
 * can affect is decoration.
 *
 * Three things this is careful about.
 *
 * **Before and after are always shown together.** An "after" score alone invites the
 * reader to judge the data; the pair invites them to judge the *plan*, which is the
 * thing on this screen that they can change. The delta is the headline for the same
 * reason.
 *
 * **A dimension that got worse is shown exactly as loudly as one that got better.**
 * Preprocessing genuinely trades dimensions off — one-hot encoding reliably costs
 * uniqueness, because rows that differed only in a category become identical — and a
 * panel that showed only the gains would be marketing. On Titanic uniqueness drops 23.6
 * points while feature quality gains 24; both are true and both are shown.
 *
 * **While a recomputation is in flight the previous reading stays on screen, dimmed.**
 * Blanking the panel on every keystroke makes the number feel unreliable even though it
 * is not, and a reader comparing two options needs the old one visible to compare
 * against.
 */

import { useEffect, useRef, useState } from "react";
import { Activity, Loader2 } from "lucide-react";
import { api, type PlanAction, type PlanHealthPreview } from "../api";
import { Badge, Delta, ScoreRing } from "../components/ui";

/** How long to sit still before asking the server.
 *
 *  The preview executes the real plan, so this is not a free call. 450ms is long enough
 *  that moving through a select with the arrow keys fires once at the end rather than
 *  once per option, and short enough that a deliberate change feels answered. */
const DEBOUNCE_MS = 450;

export function PlanHealth({
  planId,
  edits,
  onScore,
}: {
  planId: string | null;
  /** The reader's unsaved changes. Previewed as-is, so the score describes what they
   *  are looking at rather than what is stored. */
  edits: Record<string, PlanAction>;
  /** Lets the parent show the score next to the run button without fetching twice. */
  onScore?: (score: number | null) => void;
}) {
  const [preview, setPreview] = useState<PlanHealthPreview | null>(null);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // Serialised so the effect compares by value: a fresh object with identical contents
  // must not count as a change, or every parent render would trigger a run of the plan.
  const key = JSON.stringify(edits);
  const latest = useRef(0);

  useEffect(() => {
    if (!planId) return;
    const ticket = ++latest.current;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setWorking(true);
      try {
        const columns = Object.fromEntries(
          Object.entries(JSON.parse(key) as Record<string, PlanAction>).map(
            ([column, action]) => [column, { action }],
          ),
        );
        const result = await api.previewPlanHealth(planId, columns, undefined, controller.signal);
        // A reply from a request the reader has already moved past is discarded. Without
        // this, two quick changes can land out of order and leave the panel showing the
        // score for the option that was abandoned.
        if (ticket !== latest.current) return;
        setPreview(result);
        setFailed(result.ok ? null : (result.error ?? "This plan could not be run."));
        onScore?.(result.ok ? (result.comparison?.score.after ?? null) : null);
      } catch {
        if (ticket === latest.current && !controller.signal.aborted) {
          setFailed("The health preview could not be reached.");
        }
      } finally {
        if (ticket === latest.current) setWorking(false);
      }
    }, DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // `onScore` is deliberately out of the dependency list: a parent that recreates the
    // callback each render would otherwise re-run the plan on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId, key]);

  if (!planId) return null;

  const comparison = preview?.comparison;
  const score = comparison?.score;

  return (
    <section className="card mt-4 p-3" aria-busy={working}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-[11px] tracking-wide text-faint uppercase">
          <Activity size={13} aria-hidden /> Dataset health, before and after this plan
        </p>
        {working ? (
          <span className="flex items-center gap-1.5 text-[11px] text-faint">
            <Loader2 size={12} className="animate-spin" aria-hidden /> recalculating
          </span>
        ) : preview?.sampled ? (
          <span
            className="text-[11px] text-faint"
            title={`Measured on a stratified sample of ${preview.sample_rows.toLocaleString()} of ${preview.source_rows?.toLocaleString()} rows, so the panel answers quickly. The run itself uses every row.`}
          >
            sampled · {preview.sample_rows.toLocaleString()} rows
          </span>
        ) : null}
      </div>

      {failed ? (
        <p className="mt-2 text-[12px] text-warn">
          {failed} The scores below, if any, are from the last plan that ran.
        </p>
      ) : null}

      {score ? (
        <div className={`mt-3 flex flex-wrap items-center gap-5 ${working ? "opacity-60" : ""}`}>
          <ScoreRing score={score.after} size={84} label="after preprocessing" />
          <div className="space-y-1">
            <p className="tnum font-mono text-[13px]">
              <span className="text-muted">{score.before}</span>
              <span className="mx-2 text-faint">→</span>
              <span className="text-text">{score.after}</span>
            </p>
            <Delta value={score.delta} suffix=" points" />
            <p className="text-[11px] text-faint">
              {comparison!.columns.before} columns in ·{" "}
              {preview?.n_features ?? comparison!.columns.after} features out
            </p>
          </div>

          <ul className="min-w-[16rem] flex-1 space-y-[3px]">
            {comparison!.dimensions.map((dimension) => (
              <li key={dimension.key} className="flex items-center gap-2 text-[11px]">
                <span className="w-[6.5rem] shrink-0 text-faint">{dimension.label}</span>
                <span className="tnum w-9 shrink-0 text-right font-mono text-muted">
                  {dimension.before.toFixed(0)}
                </span>
                <span className="text-faint">→</span>
                <span className="tnum w-9 shrink-0 font-mono">{dimension.after.toFixed(0)}</span>
                <span
                  className={`tnum font-mono ${
                    dimension.delta > 0
                      ? "text-good"
                      : dimension.delta < 0
                        ? "text-warn"
                        : "text-faint"
                  }`}
                >
                  {dimension.delta > 0 ? "+" : ""}
                  {dimension.delta.toFixed(1)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : !failed ? (
        <p className="mt-2 text-[12px] text-faint">
          Measuring what this plan does to the data…
        </p>
      ) : null}

      {Object.keys(edits).length ? (
        <p className="mt-2.5 flex items-center gap-2 text-[11px] text-muted">
          <Badge tone="info">unsaved</Badge>
          This score includes the {Object.keys(edits).length} change
          {Object.keys(edits).length === 1 ? "" : "s"} you have not saved yet.
        </p>
      ) : null}

      <p className="mt-2 text-[11px] text-faint">
        Measured, not predicted: the plan is actually run to produce this. Dimensions that
        fall are shown too — one column per category reliably costs uniqueness, because
        rows that differed only in that category become identical.
      </p>
    </section>
  );
}
