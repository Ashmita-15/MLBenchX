/** The six-dimension health report, before a plan and across one. */

import type { Health, HealthComparison, HealthDimension } from "../api";
import { describeDimension } from "../explain/health";
import { PairedTrack } from "./bars";
import { Delta, Disclosure } from "./ui";
import { technical } from "../lib/wording";

export function DimensionBars({ health }: { health: Health }) {
  return (
    <ul className="divide-y divide-line">
      {health.dimensions.map((dimension) => (
        <DimensionRow key={dimension.key} dimension={dimension} />
      ))}
    </ul>
  );
}

function DimensionRow({ dimension }: { dimension: HealthDimension }) {
  const evidence = describeDimension(dimension);
  const columns = evidence.columns.slice(0, 6);
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="grid grid-cols-[9.5rem_minmax(0,1fr)_3.5rem] items-center gap-3">
        <span className="text-body font-semibold text-text">{dimension.label}</span>
        <span className="relative h-4" aria-hidden>
          <span className="absolute inset-0 rounded-[3px] bg-subtle" />
          <span
            className="absolute inset-y-0 left-0 rounded-[3px]"
            style={{
              width: `${dimension.score}%`,
              background: dimension.status === "concern" ? "var(--color-warn)" : "var(--color-series-1)",
            }}
          />
        </span>
        <span className="tnum text-right font-display text-section font-semibold">{dimension.score.toFixed(1)}</span>
      </div>
      <p className="mt-1 text-label text-muted">
        {dimension.status === "concern" ? <span className="font-medium text-warn">Needs attention. </span> : null}
        {technical(dimension.summary)}
        <span className="text-faint"> Weight {Math.round(dimension.weight * 100)}%.</span>
      </p>
      {columns.length ? (
        <p className="mt-0.5 text-label text-muted">
          {evidence.columnsHeading}:{" "}
          {columns.map((entry, index) => (
            <span key={`${entry.column}-${index}`}>
              {index ? "; " : ""}
              <span className="font-mono text-text">{entry.column}</span> {technical(entry.detail)}
            </span>
          ))}
          {evidence.columns.length > columns.length ? `; and ${evidence.columns.length - columns.length} more` : ""}.
        </p>
      ) : null}
    </li>
  );
}

export function HealthFormula({ health }: { health: Health }) {
  return (
    <Disclosure summary="How the score is calculated">
      <p className="text-table text-muted">{health.formula.description}</p>
      <table className="mt-2 w-full max-w-md text-table">
        <tbody>
          {health.formula.terms.map((term) => (
            <tr key={term.label} className="border-b border-line">
              <th scope="row" className="py-2 text-left font-normal text-muted">{term.label}</th>
              <td className="tnum py-2 text-right">
                {term.score.toFixed(1)} × {term.weight} = {term.contribution.toFixed(2)}
              </td>
            </tr>
          ))}
          <tr>
            <th scope="row" className="py-2 text-left font-medium">Total</th>
            <td className="tnum py-2 text-right font-medium">{health.formula.total.toFixed(2)}, shown as {health.score}</td>
          </tr>
        </tbody>
      </table>
    </Disclosure>
  );
}

/** Before and after, dimension by dimension. A dimension that got worse is drawn and
 *  worded as plainly as one that improved. */
export function HealthChange({ comparison, compact = false }: { comparison: HealthComparison; compact?: boolean }) {
  return (
    <table className="w-full text-table">
      <thead>
        <tr className="border-b border-line text-label text-faint">
          <th scope="col" className="py-2.5 text-left font-medium">Dimension</th>
          <th scope="col" className="py-2.5 pl-3 text-right font-medium">Original</th>
          {compact ? null : <th scope="col" className="w-[38%] px-4 py-1.5 text-left font-medium max-sm:hidden">0 to 100</th>}
          <th scope="col" className="py-2.5 pl-3 text-right font-medium">Prepared</th>
          <th scope="col" className="py-2.5 pl-3 text-right font-medium">Change</th>
        </tr>
      </thead>
      <tbody>
        {comparison.dimensions.map((dimension) => (
          <tr key={dimension.key} className="border-b border-line last:border-b-0">
            <th scope="row" className="py-2.5 text-left font-normal">{dimension.label}</th>
            <td className="tnum py-2.5 pl-3 text-right text-muted">{dimension.before.toFixed(1)}</td>
            {compact ? null : (
              <td className="px-4 py-1.5 max-sm:hidden">
                <PairedTrack before={dimension.before} after={dimension.after} />
              </td>
            )}
            <td className="tnum py-2.5 pl-3 text-right">{dimension.after.toFixed(1)}</td>
            <td className="py-2.5 pl-3 text-right whitespace-nowrap">
              <Delta value={dimension.delta} digits={1} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
