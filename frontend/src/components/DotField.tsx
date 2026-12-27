/**
 * A page's answer, drawn as dots on the blue field, as on the landing page.
 *
 * Each dot is a fixed number of rows (or columns, or percent), and the legend prints every
 * count, so the drawing is never the only place a number appears.
 */

import type { ReactNode } from "react";
import { int } from "../lib/format";

export type DotTone = "gold" | "soft" | "white" | "coral";
export type DotGroup = {
  key: string;
  label: ReactNode;
  count: number;
  /** Printed instead of the count, for shares and other derived figures. */
  display?: string;
  tone: DotTone;
  /** Rings: withheld, missing, dropped or wrong. */
  hollow?: boolean;
};

const FILL: Record<DotTone, string> = {
  gold: "var(--color-gold)",
  soft: "var(--color-periwinkle)",
  white: "#fff",
  coral: "var(--color-coral)",
};

const MOST = 900;
const WIDTH = 560;
const HEIGHT = 190;

/** A round number of things per dot that keeps the drawing under `MOST` dots. */
function perDot(total: number): number {
  for (let ten = 1; ; ten *= 10) {
    for (const step of [ten, ten * 2, ten * 5]) if (total / step <= MOST) return step;
  }
}

const circle = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

function Dots({ d, tone, hollow, radius }: { d: string; tone: DotTone; hollow?: boolean; radius: number }) {
  return hollow ? (
    <path d={d} fill="none" stroke={FILL[tone]} strokeWidth={Math.max(1, radius * 0.5)} />
  ) : (
    <path d={d} fill={FILL[tone]} />
  );
}

function Mark({ tone, hollow }: { tone: DotTone; hollow?: boolean }) {
  return (
    <span
      aria-hidden
      className="mt-[0.4em] h-3 w-3 shrink-0 self-start rounded-full"
      style={hollow ? { border: `3px solid ${FILL[tone]}` } : { background: FILL[tone] }}
    />
  );
}

function Key({ groups, note }: { groups: DotGroup[]; note?: ReactNode }) {
  return (
    <div className="mt-7">
      <ul className="flex flex-wrap gap-x-7 gap-y-2">
        {groups.map((group) => (
          <li key={group.key} className="flex min-w-0 items-baseline gap-2 text-white">
            <Mark tone={group.tone} hollow={group.hollow} />
            <span className="tnum font-display text-[20px] leading-6 font-semibold">{group.display ?? int(group.count)}</span>
            <span className="min-w-0 max-w-56 truncate text-field-soft">{group.label}</span>
          </li>
        ))}
      </ul>
      {note ? <p className="mt-2 text-label text-field-soft">{note}</p> : null}
    </div>
  );
}

/** Blocks of dots side by side, one per group. */
export function DotField({ groups, unit, note }: { groups: DotGroup[]; unit: string; note?: ReactNode }) {
  const present = groups.filter((group) => group.count > 0);
  const total = present.reduce((sum, group) => sum + group.count, 0);
  if (!total) return null;
  const per = perDot(total);
  const sizes = present.map((group) => Math.max(1, Math.round(group.count / per)));
  const drawn = sizes.reduce((sum, size) => sum + size, 0);
  const gap = Math.min(46, Math.sqrt((WIDTH * HEIGHT) / (drawn + present.length * 6)));
  const rows = Math.max(1, Math.min(Math.floor(HEIGHT / gap), Math.ceil(drawn / 4)));
  const between = present.length > 1 ? gap * 0.9 : 0;
  const radius = gap * 0.35;
  let left = 0;
  const blocks = present.map((group, index) => {
    const columns = Math.ceil(sizes[index] / rows);
    const d = Array.from({ length: sizes[index] }, (_, at) =>
      circle(left + (Math.floor(at / rows) + 0.5) * gap, ((at % rows) + 0.5) * gap, radius),
    ).join("");
    left += columns * gap + between;
    return { group, d };
  });
  const width = left - between;
  return (
    <div>
      <svg viewBox={`0 0 ${width} ${rows * gap}`} style={{ width, maxWidth: "100%" }} aria-hidden className="dot-field block">
        {blocks.map(({ group, d }) => <Dots key={group.key} d={d} tone={group.tone} hollow={group.hollow} radius={radius} />)}
      </svg>
      <Key groups={present} note={note ?? (per > 1 ? `One dot is ${int(per)} ${unit}s.` : `One dot is one ${unit}.`)} />
    </div>
  );
}

/** One upright stack per column of the table: solid where values exist, rings where they do not. */
export function DotColumns({ columns, note }: { columns: { key: string; present: number }[]; note: ReactNode }) {
  const gap = Math.min(15, WIDTH / (columns.length * 1.25));
  // Two dots wide per column while they fit, so a small table still fills the field.
  const wide = columns.length <= 24 ? 2 : 1;
  const tall = wide === 2 ? 20 : Math.max(10, Math.min(20, Math.floor(HEIGHT / gap)));
  const slot = wide === 2 ? Math.min(2.8 * gap, WIDTH / columns.length) : 1.25 * gap;
  const radius = gap * 0.32;
  const high = (tall / wide) * gap;
  const [solid, hollow] = [[] as string[], [] as string[]];
  columns.forEach((column, index) => {
    // A rounded-away gap would claim a column is complete, so any gap keeps one ring.
    const filled = column.present >= 1 ? tall : Math.min(tall - 1, Math.round(column.present * tall));
    for (let at = 0; at < tall; at++) {
      const [x, y] = [at % wide, Math.floor(at / wide)];
      (at < filled ? solid : hollow).push(circle(index * slot + (x + 0.5) * gap, high - (y + 0.5) * gap, radius));
    }
  });
  const width = columns.length * slot;
  return (
    <div>
      <svg viewBox={`0 0 ${width} ${high}`} style={{ width, maxWidth: "100%" }} aria-hidden className="dot-field block">
        <Dots d={solid.join("")} tone="soft" radius={radius} />
        <Dots d={hollow.join("")} tone="white" hollow radius={radius * 0.8} />
      </svg>
      <div className="mt-7">{note}</div>
    </div>
  );
}

/** A numeric column as upright stacks of dots, one stack per histogram bin. */
export function DotHistogram({ counts, from, to, unit }: { counts: number[]; from: string; to: string; unit: string }) {
  const peak = Math.max(...counts, 1);
  const most = 16;
  const per = Math.max(1, Math.ceil(peak / (most * 3)));
  const slot = WIDTH / counts.length;
  const gap = Math.min(slot / 3.6, HEIGHT / most);
  const d = counts
    .flatMap((count, bin) =>
      Array.from({ length: Math.ceil(count / per) }, (_, at) =>
        circle(bin * slot + ((at % 3) + 0.5) * gap, HEIGHT - (Math.floor(at / 3) + 0.5) * gap, gap * 0.35),
      ),
    )
    .join("");
  const top = HEIGHT - Math.ceil(Math.ceil(peak / per) / 3) * gap;
  return (
    <div>
      <svg viewBox={`0 ${top} ${WIDTH} ${HEIGHT - top}`} style={{ width: WIDTH, maxWidth: "100%" }} aria-hidden className="dot-field block">
        <Dots d={d} tone="gold" radius={gap * 0.35} />
      </svg>
      <p className="tnum mt-2 flex max-w-[560px] justify-between border-t border-white/40 pt-1.5 text-label text-field-soft">
        <span>{from}</span>
        <span>{per > 1 ? `One dot is up to ${int(per)} ${unit}s` : `One dot is one ${unit}`}</span>
        <span>{to}</span>
      </p>
    </div>
  );
}

export type FoldStrip = { key: string; label: string; folds: number[]; mean: number; lead?: boolean };

/** Fold scores on one shared scale, a row per model or run. The last step of the landing
 *  page's story, drawn from this experiment. */
export function FoldStrips({ rows, metric }: { rows: FoldStrip[]; metric: string }) {
  const all = rows.flatMap((row) => [...row.folds, row.mean]);
  const [low, high] = [Math.min(...all), Math.max(...all)];
  const span = high - low || Math.abs(high) || 1;
  const at = (value: number) => 2 + ((value - low) / span) * 96;
  const digits = Math.max(Math.abs(low), Math.abs(high)) < 100 ? 3 : 0;
  const show = (value: number) => value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (
    <figure>
      <ul className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-4">
        {rows.map((row) => (
          <li key={row.key} className="col-span-3 grid grid-cols-subgrid items-center gap-y-0 py-2 max-sm:py-1.5">
            <span className="font-display text-[17px] font-semibold text-white max-sm:col-span-3">{row.label}</span>
            <span className="relative h-7 max-sm:col-span-2" title={`Folds: ${row.folds.map(show).join(", ")}`}>
              <span aria-hidden className="absolute inset-x-0 top-1/2 h-px bg-white/35" />
              {row.folds.map((value, fold) => (
                <span
                  key={fold}
                  aria-hidden
                  className={`dot-field absolute h-3.5 w-3.5 -translate-x-1/2 rounded-full ${row.lead ? "bg-gold" : "bg-periwinkle"}`}
                  style={{ left: `${at(value)}%`, top: fold % 2 ? 9 : 5 }}
                />
              ))}
              <span aria-hidden className="absolute inset-y-0.5 w-0.5 -translate-x-1/2 bg-white" style={{ left: `${at(row.mean)}%` }} />
            </span>
            <span className="tnum text-right font-display text-[17px] font-semibold text-white">{show(row.mean)}</span>
          </li>
        ))}
      </ul>
      <figcaption className="mt-3 text-label text-field-soft">
        Each dot is one fold's {metric}. The line and the number are the average. The scale runs from {show(low)} to {show(high)}.
      </figcaption>
    </figure>
  );
}
