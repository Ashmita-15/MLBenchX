/** Everything measured about one column. The body of both column inspectors. */

import type { ReactNode } from "react";
import type { ColumnPlan, ColumnProfile } from "../api";
import { Term } from "../explain/Term";
import { int, num, pct } from "../lib/format";
import { skewReading } from "../lib/wording";
import { Distribution } from "./charts";
import { SubHeading } from "./ui";

type Row = { label: ReactNode; training?: ReactNode; full?: ReactNode };

/**
 * Two readings of the same column, kept in separate columns because they answer
 * different questions: decisions come from the training rows, the charts from the file.
 */
function StatisticsTable({ profile, plan }: { profile?: ColumnProfile; plan?: ColumnPlan }) {
  const s = plan?.stats;
  const f = profile?.stats;
  const missing = (count: unknown, rate: unknown) =>
    count === undefined ? undefined : Number(count) === 0 ? "0" : `${int(Number(count))} (${pct(Number(rate))})`;
  const top = profile?.top_values[0];

  const rows: Row[] = [
    { label: "Rows", training: s && num(s.rows_measured), full: profile && int(profile.n_rows) },
    { label: "Missing values", training: s && missing(s.n_missing, s.missing_rate), full: profile && missing(profile.n_missing, profile.missing_rate) },
    { label: <Term name="cardinality">Distinct values</Term>, training: s && num(s.n_unique), full: profile && int(profile.n_unique) },
    { label: "Most frequent share", training: s?.top_share === undefined ? undefined : pct(Number(s.top_share)), full: top && pct(top.share) },
    { label: "Mode", full: top && top.count > 1 ? <span className="font-mono break-all">{top.value}</span> : undefined },
    { label: <Term name="mean">Mean</Term>, training: s?.mean === undefined ? undefined : num(s.mean), full: f?.mean === undefined ? undefined : num(f.mean) },
    { label: <Term name="median">Median</Term>, training: s?.median === undefined ? undefined : num(s.median), full: f?.median === undefined ? undefined : num(f.median) },
    { label: "Standard deviation", full: f?.std === undefined ? undefined : num(f.std) },
    { label: "Minimum", full: f?.min === undefined ? undefined : num(f.min) },
    { label: "First quartile", full: f?.q1 === undefined ? undefined : num(f.q1) },
    { label: "Third quartile", full: f?.q3 === undefined ? undefined : num(f.q3) },
    { label: "Maximum", full: f?.max === undefined ? undefined : num(f.max) },
    { label: <Term name="skew">Skewness</Term>, training: s?.skew === undefined ? undefined : num(s.skew), full: f?.skew === undefined ? undefined : num(f.skew) },
    {
      label: <Term name="outlier">IQR outliers</Term>,
      full: profile?.outliers
        ? profile.outliers.count
          ? `${int(profile.outliers.count)} (${pct(profile.outliers.share)})`
          : "0"
        : undefined,
    },
  ].filter((row) => row.training !== undefined || row.full !== undefined);

  return (
    <table className="w-full text-table">
      <thead>
        <tr className="border-b border-line text-label text-faint">
          <th scope="col" className="py-2 text-left font-medium">Statistic</th>
          {plan ? <th scope="col" className="py-2 pl-3 text-right font-medium">Training rows</th> : null}
          {profile ? <th scope="col" className="py-2 pl-3 text-right font-medium">Full dataset</th> : null}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index} className="border-b border-line last:border-b-0">
            <th scope="row" className="py-2 text-left font-normal text-muted">{row.label}</th>
            {plan ? <td className="tnum py-2 pl-3 text-right">{row.training ?? <span className="text-faint">–</span>}</td> : null}
            {profile ? <td className="tnum py-2 pl-3 text-right">{row.full ?? <span className="text-faint">–</span>}</td> : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ColumnEvidence({
  profile,
  plan,
}: {
  profile: ColumnProfile | undefined;
  /** Present on the preprocessing screen, where the decision's own statistics exist. */
  plan?: ColumnPlan;
}) {
  const skew = Number(profile?.stats?.skew);
  return (
    <>
      <section className="px-5 py-5 md:px-7">
        <SubHeading aside={profile ? "Full dataset" : undefined}>Distribution</SubHeading>
        {profile ? (
          <Distribution profile={profile} />
        ) : (
          <p className="text-table text-faint">The profile is not available, so there is no distribution to draw.</p>
        )}
        {profile?.histogram?.kind === "numeric" && Number.isFinite(skew) ? (
          <p className="text-label text-muted">
            Skewness {num(skew)}: {skewReading(skew)}.
          </p>
        ) : null}
      </section>
      <section className="border-t border-line px-5 py-5 md:px-7">
        <SubHeading>Statistics</SubHeading>
        <StatisticsTable profile={profile} plan={plan} />
        {profile?.outliers ? (
          <p className="mt-2 text-label text-faint">
            Outliers fall outside {num(profile.outliers.lower)} to {num(profile.outliers.upper)}. Being unusual does not
            make a value wrong.
          </p>
        ) : null}
      </section>
    </>
  );
}
