/**
 * Charts drawn in HTML: ranked bars, paired tracks, the confusion matrix.
 *
 * These are lists and tables of names, and a name is the thing being read. HTML text
 * wraps and truncates where an SVG tick label is clipped, and none of these needs the
 * charting library, so a screen that uses only these does not download it.
 */

import { useState, type ReactNode } from "react";
import { int, pct } from "../lib/format";

export function Legend({ items }: { items: { label: string; color: string; dashed?: boolean }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-label text-muted">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span
            aria-hidden
            className={item.dashed ? "w-4 border-t-[1.5px] border-dashed" : "h-2.5 w-2.5 rounded-[2px]"}
            style={item.dashed ? { borderColor: item.color } : { background: item.color }}
          />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------------
// Ranked horizontal bars
// ---------------------------------------------------------------------------------

export type RankedItem = {
  key: string;
  label: ReactNode;
  value: number;
  display: string;
  color?: string;
  selected?: boolean;
  title?: string;
};

/** Horizontal bars from a zero baseline, each with its value printed. Negative values
 *  are drawn to the left of zero rather than folded into it. */
export function RankedBars({
  items,
  label,
  max,
  onSelect,
  labelWidth = "minmax(5rem,34%)",
  mono = true,
}: {
  items: RankedItem[];
  label: string;
  /** The value at the right-hand edge. Set it to compare several lists on one scale. */
  max?: number;
  onSelect?: (key: string) => void;
  labelWidth?: string;
  mono?: boolean;
}) {
  const high = Math.max(max ?? 0, ...items.map((item) => item.value), 0) || 1;
  const low = Math.min(0, ...items.map((item) => item.value));
  const span = high - low;
  const zero = (-low / span) * 100;

  return (
    // One grid for the whole list, shared by every row. Were each row its own grid, the
    // printed value's width would set that row's bar length and equal bars would differ.
    <ul
      aria-label={label}
      className="grid gap-x-3 gap-y-0.5"
      style={{ gridTemplateColumns: `${labelWidth} minmax(3rem,1fr) auto` }}
    >
      {items.map((item) => {
        const width = (Math.abs(item.value) / span) * 100;
        const body = (
          <>
            <span className={`truncate text-left text-text ${mono ? "font-mono text-[14px]" : "text-table"}`} title={item.title}>
              {item.label}
            </span>
            <span className="relative h-4" aria-hidden>
              {low < 0 ? <span className="absolute inset-y-[-3px] w-px bg-line-strong" style={{ left: `${zero}%` }} /> : null}
              <span
                className={`absolute inset-y-0 ${item.value < 0 ? "rounded-l-[3px]" : "rounded-r-[3px]"}`}
                style={{
                  left: `${item.value < 0 ? zero - width : zero}%`,
                  width: `${item.value === 0 ? 0 : Math.max(width, 0.4)}%`,
                  background: item.color ?? "var(--color-series-1)",
                }}
              />
            </span>
            <span className="tnum text-right text-[14px] whitespace-nowrap text-muted">{item.display}</span>
          </>
        );
        const row = "col-span-3 grid grid-cols-subgrid items-center px-2 py-1.5";
        return (
          <li key={item.key} className="col-span-3 grid grid-cols-subgrid">
            {onSelect ? (
              <button
                type="button"
                aria-pressed={item.selected}
                onClick={() => onSelect(item.key)}
                className={`${row} rounded-[4px] hover:bg-subtle ${
                  item.selected ? "bg-accent-surface" : ""
                }`}
              >
                {body}
              </button>
            ) : (
              <div className={row}>
                {body}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------------
// Confusion matrix
// ---------------------------------------------------------------------------------

/** Rows are actual classes and columns predicted. Shading is the share of the actual
 *  class, so a rare class is as legible as a common one; the count is always printed. */
export function ConfusionMatrix({ matrix, labels }: { matrix: number[][]; labels: string[] }) {
  const [hover, setHover] = useState<[number, number] | null>(null);
  return (
    <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Confusion matrix">
      <table className="border-separate border-spacing-0.5 text-table">
        <caption className="sr-only">Actual class by row, predicted class by column</caption>
        <thead>
          <tr>
            <td />
            <th scope="colgroup" colSpan={labels.length} className="pb-1 text-left text-label font-medium text-muted">
              Predicted
            </th>
          </tr>
          <tr>
            <th scope="col" className="pr-3 text-left text-label font-medium text-muted">Actual</th>
            {labels.map((label) => (
              <th key={label} scope="col" className="max-w-24 truncate px-2 font-mono text-label font-medium text-text" title={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.map((row, r) => {
            const total = row.reduce((sum, value) => sum + value, 0);
            return (
              <tr key={labels[r]}>
                <th scope="row" className="max-w-32 truncate pr-3 text-left font-mono text-label font-medium text-text" title={labels[r]}>
                  {labels[r]}
                </th>
                {row.map((value, c) => {
                  const share = total ? value / total : 0;
                  const lit = hover?.[0] === r && hover[1] === c;
                  return (
                    <td
                      key={labels[c]}
                      onMouseEnter={() => setHover([r, c])}
                      onMouseLeave={() => setHover(null)}
                      title={`${pct(share)} of actual ${labels[r]} predicted as ${labels[c]}`}
                      className={`tnum h-14 min-w-20 rounded-[3px] px-2 text-center font-medium ${lit ? "outline-2 outline-accent" : ""}`}
                      style={{
                        background: `color-mix(in srgb, var(--color-series-1) ${Math.round(share * 82 + 4)}%, white)`,
                        color: share > 0.55 ? "white" : "var(--color-text)",
                      }}
                    >
                      {int(value)}
                      <span className="block text-label leading-4 font-normal">{pct(share, 0)}</span>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------------
// Health dimensions
// ---------------------------------------------------------------------------------

/** Two readings of one dimension on a 0-100 track: a hollow mark before, solid after. */
export function PairedTrack({ before, after }: { before: number; after: number }) {
  const left = Math.min(before, after);
  const worse = after < before - 0.05;
  return (
    <span className="relative block h-3 min-w-16" aria-hidden>
      <span className="absolute inset-x-0 top-1/2 h-px bg-line-strong" />
      <span
        className="absolute top-1/2 h-[3px] -translate-y-1/2"
        style={{
          left: `${left}%`,
          width: `${Math.abs(after - before)}%`,
          background: worse ? "var(--color-danger)" : "var(--color-series-1)",
        }}
      />
      <span className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-faint bg-surface" style={{ left: `${before}%` }} />
      <span
        className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
        style={{ left: `${after}%`, background: worse ? "var(--color-danger)" : "var(--color-series-1)" }}
      />
    </span>
  );
}
