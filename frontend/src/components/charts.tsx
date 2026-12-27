/**
 * The charts. Flat marks on hairline grids, every axis titled, every value reachable as
 * text: either printed beside the mark or in the table the chart sits next to.
 */

import type { ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ErrorBar,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ColumnProfile, Histogram } from "../api";
import { int, num, pct, score } from "../lib/format";
import { SERIES } from "../lib/series";
import { Legend, RankedBars } from "./bars";

const TICK = { fontSize: 13, fill: "var(--color-muted)" } as const;
const AXIS = "var(--color-line-strong)";
const GRID = "var(--color-grid)";
const HOVER = { fill: "var(--color-subtle)" } as const;

function TooltipBox({ title, rows }: { title: ReactNode; rows: { label: string; value: string; color?: string }[] }) {
  return (
    <div className="rounded-control border border-line-strong bg-surface px-3 py-2 text-label shadow-md">
      <p className="font-medium text-text">{title}</p>
      {rows.map((row) => (
        <p key={row.label} className="tnum flex items-center gap-2 text-muted">
          {row.color ? <span className="h-2 w-2 rounded-[2px]" style={{ background: row.color }} /> : null}
          <span>{row.label}</span>
          <span className="ml-auto pl-3 font-medium text-text">{row.value}</span>
        </p>
      ))}
    </div>
  );
}

type RechartsTip<T> = { active?: boolean; payload?: readonly { payload?: T }[] };

// ---------------------------------------------------------------------------------
// Distribution of one column
// ---------------------------------------------------------------------------------

type Bin = { label: string; range: string; count: number };

function bins(histogram: Histogram): Bin[] {
  if (histogram.kind === "categorical") {
    const rows = histogram.labels.map((label, index) => ({
      label,
      range: label,
      count: histogram.counts[index] ?? 0,
    }));
    if (histogram.other > 0) {
      rows.push({ label: "Other", range: "All other values combined", count: histogram.other });
    }
    return rows;
  }
  return histogram.counts.map((count, index) => ({
    label: num(histogram.edges[index]),
    range: `${num(histogram.edges[index])} to ${num(histogram.edges[index + 1])}`,
    count,
  }));
}

/**
 * A number with a handful of values is a set of codes, not a range. Binning a 0/1 target
 * invents a "0.5" on the axis, so those columns are drawn one bar per value.
 */
function discreteValues(profile: ColumnProfile | null | undefined): Bin[] | null {
  if (!profile || profile.n_unique > 8 || profile.top_values.length !== profile.n_unique) return null;
  return [...profile.top_values]
    .sort((a, b) => Number(a.value) - Number(b.value))
    .map((one) => ({ label: one.value, range: `${profile.column} = ${one.value}`, count: one.count }));
}

/**
 * A column's distribution, from the bins the server computed over the full dataset.
 *
 * Numeric columns are a histogram; categories are ranked bars, because category names
 * are long and an x-axis would clip them.
 */
export function Distribution({
  profile,
  height = 210,
  limit = 8,
}: {
  profile: ColumnProfile | null | undefined;
  height?: number;
  limit?: number;
}) {
  const histogram = profile?.histogram;
  const column = profile?.column ?? "";
  if (!histogram?.counts?.length) {
    return <p className="text-table text-faint">No distribution is available for this column.</p>;
  }
  const values = histogram.kind === "numeric" ? discreteValues(profile) : null;
  const data = values ?? bins(histogram);
  const total = data.reduce((sum, bin) => sum + bin.count, 0);

  if (histogram.kind === "categorical") {
    // A column where every label occurs once has no distribution to draw, only names.
    if (histogram.counts.every((count) => count <= 1)) {
      return (
        <p className="text-table text-muted">
          Every listed value occurs once, so there is no frequency distribution to plot.
        </p>
      );
    }
    const shown = data.slice(0, limit);
    const hidden = data.slice(limit);
    return (
      <div>
        <RankedBars
          label={`Value frequencies of ${column}`}
          items={shown.map((bin) => ({
            key: bin.label,
            label: bin.label,
            value: bin.count,
            display: `${int(bin.count)} · ${pct(bin.count / Math.max(total, 1))}`,
          }))}
        />
        {hidden.length ? (
          <p className="mt-1.5 text-label text-faint">
            {int(hidden.reduce((sum, bin) => sum + bin.count, 0))} further rows in {hidden.length} other
            groups are not shown.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <figure
      role="img"
      aria-label={values ? `Rows per value of ${column}: ${data.map((bin) => `${bin.label}, ${int(bin.count)}`).join("; ")}.` : `Histogram of ${column}: ${data.length} bins from ${num(histogram.edges[0])} to ${num(
        histogram.edges.at(-1),
      )}, ${int(total)} values.`}
    >
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 8, bottom: 18, left: 0 }} barCategoryGap={values ? "30%" : 1}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis
              dataKey="label"
              tick={TICK}
              stroke={AXIS}
              tickLine={false}
              minTickGap={24}
              label={{ value: column, position: "insideBottom", offset: -12, fontSize: 13, fill: "var(--color-faint)" }}
            />
            <YAxis
              tick={TICK}
              stroke="none"
              width={44}
              allowDecimals={false}
              label={{ value: "Rows", angle: -90, position: "insideLeft", offset: 6, fontSize: 13, fill: "var(--color-faint)" }}
            />
            <Tooltip
              cursor={HOVER}
              isAnimationActive={false}
              content={({ active, payload }: RechartsTip<Bin>) =>
                active && payload?.[0]?.payload ? (
                  <TooltipBox
                    title={payload[0].payload.range}
                    rows={[
                      { label: "Rows", value: int(payload[0].payload.count) },
                      { label: "Share", value: pct(payload[0].payload.count / Math.max(total, 1)) },
                    ]}
                  />
                ) : null
              }
            />
            <Bar dataKey="count" fill="var(--color-series-1)" radius={[2, 2, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------------------------
// Model comparison
// ---------------------------------------------------------------------------------

export type ModelPoint = {
  family: string;
  label: string;
  train: number | null;
  cv: number | null;
  sd: number | null;
  heldOut: number | null;
};

const ROW_PX = 40;

/** Rounded bounds around the data, for a dot plot. Dots encode position, not length, so
 *  the axis need not start at zero; its bounds are printed on the ticks. */
/** Evenly spaced round ticks. Letting the axis divide the range itself gives steps such as
 *  0.25, which then print as "0.3" beside a line drawn at 0.25. */
function roundTicks(low: number, high: number): number[] {
  const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5].find((size) => (high - low) / size <= 6) ?? (high - low) / 5;
  const first = Math.ceil(low / step - 1e-9);
  const last = Math.floor(high / step + 1e-9);
  return Array.from({ length: last - first + 1 }, (_, index) => Number(((first + index) * step).toFixed(6)));
}

function dotDomain(points: ModelPoint[]): [number, number] {
  const values = points.flatMap((point) =>
    point.cv === null ? [] : [point.cv - (point.sd ?? 0), point.cv + (point.sd ?? 0)],
  );
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = Math.max((high - low) * 0.12, 0.005);
  const step = high - low > 0.5 ? 0.1 : high - low > 0.1 ? 0.05 : 0.01;
  return [Math.floor((low - pad) / step) * step, Math.ceil((high + pad) / step) * step];
}

/** CV mean per model with one standard deviation either side. */
export function CvIntervals({ points, metric }: { points: ModelPoint[]; metric: string }) {
  const data = points.filter((point) => point.cv !== null).map((point) => ({ ...point, sd: point.sd ?? 0 }));
  if (!data.length) {
    return <p className="text-table text-faint">No model in this run has cross-validated scores.</p>;
  }
  const [low, high] = dotDomain(data);
  return (
    <figure role="img" aria-label={`Cross-validated ${metric}, mean and standard deviation per model: ${data
      .map((point) => `${point.label} ${score(point.cv, 3)} ± ${score(point.sd, 3)}`)
      .join("; ")}.`}>
      <div style={{ height: data.length * ROW_PX + 48 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ScatterChart margin={{ top: 4, right: 16, bottom: 22, left: 0 }}>
            <CartesianGrid stroke={GRID} horizontal={false} />
            <XAxis
              type="number"
              dataKey="cv"
              domain={[low, high]}
              ticks={roundTicks(low, high)}
              tick={TICK}
              stroke={AXIS}
              tickLine={false}
              tickFormatter={(value: number) => value.toFixed(2)}
              label={{ value: `${metric}, CV mean ± 1 SD`, position: "insideBottom", offset: -14, fontSize: 13, fill: "var(--color-faint)" }}
            />
            <YAxis
              type="category"
              dataKey="label"
              allowDuplicatedCategory={false}
              reversed
              tick={TICK}
              stroke="none"
              width={156}
            />
            <Tooltip
              cursor={false}
              isAnimationActive={false}
              content={({ active, payload }: RechartsTip<ModelPoint>) =>
                active && payload?.[0]?.payload ? (
                  <TooltipBox
                    title={payload[0].payload.label}
                    rows={[
                      { label: "CV mean", value: score(payload[0].payload.cv) },
                      { label: "CV SD", value: score(payload[0].payload.sd) },
                    ]}
                  />
                ) : null
              }
            />
            <Scatter data={data} fill={SERIES.cv.color} isAnimationActive={false}>
              <ErrorBar dataKey="sd" direction="x" width={5} stroke={SERIES.cv.color} strokeWidth={1.5} />
            </Scatter>
          </ScatterChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

/** Training, cross-validated and held-out scores side by side, on one axis from zero. */
export function ScoreComparison({
  points,
  metric,
  baseline,
}: {
  points: ModelPoint[];
  metric: string;
  /** The trivial model's held-out score, when there is one. */
  baseline: number | null;
}) {
  const series = (["train", "cv", "heldOut"] as const).filter((key) =>
    points.some((point) => point[key] !== null),
  );
  const values = points.flatMap((point) => series.map((key) => point[key] ?? 0));
  const lowest = Math.min(0, baseline ?? 0, ...values);
  const low = lowest < 0 ? Math.floor(lowest * 10) / 10 : 0;
  // Bounded scores end at 1. An error metric such as RMSE is in the target's own units.
  const peak = Math.max(baseline ?? 0, ...values);
  const high = peak <= 1 ? 1 : peak * 1.05;
  const bounded = high === 1 && low >= -5;
  return (
    <figure role="img" aria-label={`${metric} on training, cross-validation and held-out rows for ${points.length} models. The leaderboard lists every value.`}>
      <Legend
        items={[
          ...series.map((key) => SERIES[key]),
          ...(baseline === null
            ? []
            : [{ label: `Baseline, held-out ${score(baseline, 3)}`, color: "var(--color-muted)", dashed: true }]),
        ]}
      />
      <div className="mt-2" style={{ height: points.length * (series.length * 12 + 18) + 44 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={points} layout="vertical" barSize={9} barGap={2} margin={{ top: 4, right: 16, bottom: 22, left: 0 }}>
            <CartesianGrid stroke={GRID} horizontal={false} />
            <XAxis
              type="number"
              domain={[low, high]}
              ticks={bounded ? roundTicks(low, high) : undefined}
              tick={TICK}
              stroke={AXIS}
              tickLine={false}
              tickFormatter={(value: number) => (bounded ? value.toFixed(1) : num(value))}
              label={{ value: metric, position: "insideBottom", offset: -14, fontSize: 13, fill: "var(--color-faint)" }}
            />
            <YAxis type="category" dataKey="label" tick={TICK} stroke="none" width={156} interval={0} />
            <Tooltip
              cursor={HOVER}
              isAnimationActive={false}
              content={({ active, payload }: RechartsTip<ModelPoint>) =>
                active && payload?.[0]?.payload ? (
                  <TooltipBox
                    title={payload[0].payload.label}
                    rows={series.map((key) => ({
                      label: SERIES[key].label,
                      value: score(payload[0].payload?.[key]),
                      color: SERIES[key].color,
                    }))}
                  />
                ) : null
              }
            />
            {series.map((key) => (
              <Bar key={key} dataKey={key} fill={SERIES[key].color} radius={[0, 3, 3, 0]} isAnimationActive={false} />
            ))}
            {baseline === null ? null : (
              <ReferenceLine x={baseline} stroke="var(--color-muted)" strokeWidth={1.5} strokeDasharray="6 4" />
            )}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

/** Each fold's score against the CV mean. The axis starts at zero, so a 0.03 spread is
 *  not drawn as a staircase. */
export function FoldChart({ scores, mean, metric }: { scores: number[]; mean: number | null; metric: string }) {
  const data = scores.map((value, index) => ({ fold: `${index + 1}`, value }));
  const low = Math.min(0, ...scores);
  const bounded = Math.max(...scores) <= 1;
  return (
    <figure role="img" aria-label={`${metric} for each of ${scores.length} folds: ${scores.map((one) => score(one, 3)).join(", ")}.`}>
      <div style={{ height: 190 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 4, bottom: 4, left: 0 }} barSize={22}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis
              dataKey="fold"
              height={54}
              // The score sits under its fold: above the bar, the mean line runs through it.
              tick={({ x, y, payload }: { x: number | string; y: number | string; payload: { value: string } }) => (
                <text x={x} y={y} textAnchor="middle" fontSize={13} className="tnum">
                  <tspan x={x} dy={12} fill="var(--color-faint)">{payload.value}</tspan>
                  <tspan x={x} dy={15} fill="var(--color-text)">{score(scores[Number(payload.value) - 1], 3)}</tspan>
                </text>
              )}
              stroke={AXIS}
              tickLine={false}
              label={{ value: "Fold and its score", position: "insideBottom", offset: 0, fontSize: 13, fill: "var(--color-faint)" }}
            />
            <YAxis
              tick={TICK}
              stroke="none"
              width={bounded ? 34 : 48}
              domain={bounded ? [low, 1] : [low, "auto"]}
              ticks={bounded ? [-1, -0.5, 0, 0.5, 1].filter((tick) => tick >= low) : undefined}
              interval={0}
              tickFormatter={(value: number) => (bounded ? value.toFixed(1) : num(value))}
            />
            <Tooltip
              cursor={HOVER}
              isAnimationActive={false}
              content={({ active, payload }: RechartsTip<{ fold: string; value: number }>) =>
                active && payload?.[0]?.payload ? (
                  <TooltipBox title={`Fold ${payload[0].payload.fold}`} rows={[{ label: metric, value: score(payload[0].payload.value) }]} />
                ) : null
              }
            />
            <Bar
              dataKey="value"
              fill={SERIES.cv.color}
              radius={[3, 3, 0, 0]}
              isAnimationActive={false}
            />
            {mean === null ? null : (
              <ReferenceLine y={mean} stroke="var(--color-muted)" strokeWidth={1.5} strokeDasharray="6 4" />
            )}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------------

export type TryPoint = { trial: number; score: number };

/** Every set of settings tried, in order, against the ones the model already had. */
export function TuningTries({ points, current, best, metric }: { points: TryPoint[]; current: number | null; best: number | null; metric: string }) {
  if (!points.length) return null;
  const values = points.map((point) => point.score);
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const pad = Math.max((high - low) * 0.12, 0.005);
  const last = Math.max(points[points.length - 1].trial, 8);
  const winner = points.filter((point) => point.trial === best);
  const others = points.filter((point) => point.trial !== best);
  return (
    <figure role="img" aria-label={`${metric} of ${points.length} tries, from ${score(low, 3)} to ${score(high, 3)}. ${current === null ? "" : `The current settings score ${score(current, 3)}.`}`}>
      <div className="h-[280px]">
        <ResponsiveContainer width="100%" height="100%">
          <ScatterChart margin={{ top: 16, right: 16, bottom: 22, left: 0 }}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis type="number" dataKey="trial" domain={[0.5, last + 0.5]} allowDecimals={false} tick={TICK} stroke={AXIS} tickLine={false}
              label={{ value: "Try", position: "insideBottom", offset: -14, fontSize: 13, fill: "var(--color-faint)" }} />
            <YAxis type="number" dataKey="score" domain={[low - pad, high + pad]} tick={TICK} stroke="none" width={56} tickFormatter={(value: number) => value.toFixed(3)} />
            <Tooltip
              cursor={false}
              isAnimationActive={false}
              content={({ active, payload }: RechartsTip<TryPoint>) =>
                active && payload?.[0]?.payload ? (
                  <TooltipBox title={payload[0].payload.trial === 1 ? "Current settings" : `Try ${payload[0].payload.trial}`} rows={[{ label: `${metric}, CV mean`, value: score(payload[0].payload.score) }]} />
                ) : null
              }
            />
            {current === null ? null : <ReferenceLine y={current} stroke="var(--color-text)" strokeDasharray="4 4" />}
            <Scatter data={others} fill="var(--color-series-1)" fillOpacity={0.4} isAnimationActive={false} />
            <Scatter data={winner} fill="var(--color-series-2)" isAnimationActive={false} />
          </ScatterChart>
        </ResponsiveContainer>
      </div>
      <Legend
        items={[
          { label: "A try", color: "color-mix(in srgb, var(--color-series-1) 40%, white)" },
          { label: "Best", color: "var(--color-series-2)" },
          { label: "Current settings", color: "var(--color-text)", dashed: true },
        ]}
      />
    </figure>
  );
}
