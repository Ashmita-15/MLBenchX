/**
 * One prediction as a walk: where the model starts, what each column moves it by, where
 * it ends. Drawn in HTML so column names and values stay readable text at every width.
 */

import type { ReactNode } from "react";
import type { ExplainedRow, ShapDetail } from "../../api";
import { rowValue, type Unit } from "../../explain/shap";
import { plural } from "../../lib/format";

const MOST = 7;

type Step = { key: string; name: ReactNode; value: string; push: number; from: number; to: number };

function stepsOf(example: ExplainedRow): Step[] {
  // One more than the limit is shown whole: "1 other column" would save no room.
  const whole = example.columns.length <= MOST + 1;
  const named = whole ? example.columns : example.columns.slice(0, MOST);
  const rest = whole ? [] : example.columns.slice(MOST);
  let total = example.base;
  const walk = (key: string, name: ReactNode, value: string, push: number): Step => {
    const from = total;
    total += push;
    return { key, name, value, push, from, to: total };
  };
  const steps = named.map((piece) => walk(`column:${piece.column}`, <span className="font-mono">{piece.column}</span>, rowValue(piece), piece.push));
  if (rest.length) steps.push(walk("rest", plural(rest.length, "other column"), "added together", rest.reduce((sum, piece) => sum + piece.push, 0)));
  return steps;
}

export function Waterfall({ example, unit, output, background }: {
  example: ExplainedRow;
  unit: Unit;
  output: ShapDetail["output"];
  background: number;
}) {
  const steps = stepsOf(example);
  const marks = [example.base, example.output, ...steps.map((step) => step.to), ...(output.threshold === null ? [] : [output.threshold])];
  const [low, high] = [Math.min(...marks), Math.max(...marks)];
  const span = high - low || 1;
  const at = (value: number) => 2 + ((value - low) / span) * 96;

  const line = (value: number, side: string) => <span className={`absolute w-px -translate-x-1/2 bg-white/50 ${side}`} style={{ left: `${at(value)}%` }} />;
  const row = (key: string, name: ReactNode, value: ReactNode, track: ReactNode, figure: string, strong = false) => (
    <li key={key} className="col-span-3 grid grid-cols-subgrid items-center">
      <span className="min-w-0 py-1.5 text-white max-sm:col-span-2 max-sm:pb-0">
        <span className={`block truncate ${strong ? "font-display text-[18px] font-semibold" : "font-semibold"}`}>{name}</span>
        <span className="block truncate text-table text-field-soft" title={typeof value === "string" ? value : undefined}>{value}</span>
      </span>
      <span aria-hidden className="relative min-h-13 self-stretch max-sm:order-3 max-sm:col-span-3 max-sm:min-h-9">
        {output.threshold === null ? null : (
          <span className="absolute inset-y-0 border-l border-dashed border-white/60" style={{ left: `${at(output.threshold)}%` }} />
        )}
        {track}
      </span>
      <span className={`tnum text-right whitespace-nowrap text-white ${strong ? "font-display text-[24px] font-semibold" : "font-display text-[18px] font-semibold"}`}>{figure}</span>
    </li>
  );
  const point = (value: number, look: string) => (
    <span className={`absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full ${look}`} style={{ left: `${at(value)}%` }} />
  );

  return (
    <ol className="grid grid-cols-[minmax(7rem,15rem)_minmax(0,1fr)_auto] gap-x-6 max-sm:gap-x-3">
      {row(
        "start", "Starting point", `average of ${plural(background, "training row")}`,
        <>{line(example.base, "top-1/2 bottom-0")}{point(example.base, "border-[3px] border-white bg-field")}</>,
        unit.level(example.base), true,
      )}
      {steps.map((step) =>
        row(
          step.key, step.name, step.value,
          <>
            {line(step.from, "top-0 bottom-1/2")}
            {line(step.to, "top-1/2 bottom-0")}
            <span
              className={`dot-field absolute top-1/2 h-6 min-w-[3px] -translate-y-1/2 rounded-[4px] max-sm:h-5 ${step.push < 0 ? "bg-coral" : "bg-gold"}`}
              style={{ left: `${at(Math.min(step.from, step.to))}%`, width: `${(Math.abs(step.push) / span) * 96}%` }}
            />
          </>,
          unit.push(step.push),
        ),
      )}
      {row(
        "end", "The model's answer", output.kind === "score" ? "final score" : output.kind === "probability" ? "final probability" : "final prediction",
        <>{line(example.output, "top-0 bottom-1/2")}{point(example.output, "bg-white")}</>,
        unit.level(example.output), true,
      )}
    </ol>
  );
}
