/** What the file contains, before anything is decided about it. */

import { useEffect, useMemo, useState } from "react";
import type { ColumnProfile } from "../api";
import { RankedBars } from "../components/bars";
import { Distribution } from "../components/charts";
import { ColumnEvidence } from "../components/ColumnEvidence";
import { DotColumns } from "../components/DotField";
import { DimensionBars, HealthFormula } from "../components/Health";
import { MasterDetail } from "../components/MasterDetail";
import { RowTable } from "../components/RowTable";
import {
  Alert,
  Badge,
  ButtonLink,
  Loading,
  MetricStrip,
  SearchInput,
  Section,
  Select,
  Skeleton,
  SortHeader,
  Tabs,
} from "../components/ui";
import { useExperiment } from "../experiment/context";
import { bytes, fileFormat, int, kindLabel, num, pct } from "../lib/format";
import { sectionHref } from "../lib/router";
import { flagLabel, technical } from "../lib/wording";
import { Page } from "../shell/AppShell";

type SortKey = "position" | "column" | "missing" | "distinct" | "outliers";

function FeatureTable({
  columns,
  target,
  selected,
  onSelect,
}: {
  columns: ColumnProfile[];
  target: string | null;
  selected: string | null;
  onSelect: (name: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: "position", descending: false });

  const kinds = [...new Set(columns.map((column) => column.kind))];
  const value = (column: ColumnProfile): number | string => {
    if (sort.key === "column") return column.column.toLowerCase();
    if (sort.key === "missing") return column.missing_rate;
    if (sort.key === "distinct") return column.n_unique;
    if (sort.key === "outliers") return column.outliers?.count ?? -1;
    return columns.indexOf(column);
  };
  const shown = columns
    .filter((column) => column.column.toLowerCase().includes(query.trim().toLowerCase()))
    .filter((column) => kind === "all" || column.kind === kind)
    .sort((a, b) => {
      const [left, right] = [value(a), value(b)];
      const order = typeof left === "string" ? left.localeCompare(String(right)) : left - Number(right);
      return sort.descending ? -order : order;
    });

  const heading = (key: SortKey, label: string) => (
    <SortHeader
      active={sort.key === key}
      descending={sort.descending}
      onClick={() => setSort({ key, descending: sort.key === key ? !sort.descending : key !== "column" })}
    >
      {label}
    </SortHeader>
  );

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <SearchInput value={query} onChange={setQuery} label="Search columns" />
        {kinds.length > 1 ? (
          <Select
            value={kind}
            onChange={setKind}
            label="Filter by type"
            options={[{ value: "all", label: "All types" }, ...kinds.map((one) => ({ value: one, label: kindLabel(one) }))]}
          />
        ) : null}
        <span className="tnum ml-auto text-label text-faint" role="status">
          {shown.length} of {columns.length} columns
        </span>
      </div>
      <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Columns">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{heading("column", "Column")}</th>
              <th scope="col">Type</th>
              <th scope="col" className="num">{heading("missing", "Missing")}</th>
              <th scope="col" className="num">{heading("distinct", "Distinct")}</th>
              <th scope="col" className="num max-sm:hidden">Median</th>
              <th scope="col" className="num max-md:hidden">Skewness</th>
              <th scope="col" className="num max-md:hidden">{heading("outliers", "Outliers")}</th>
              <th scope="col" className="max-sm:hidden">Notes</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((column) => (
              <tr
                key={column.column}
                data-selectable
                data-selected={column.column === selected}
                className="cursor-pointer"
                onClick={() => onSelect(column.column)}
              >
                <td className="max-w-56">
                  <button type="button" aria-pressed={column.column === selected} className="block max-w-full truncate font-mono text-left" title={column.column}>
                    {column.column}
                  </button>
                </td>
                <td className="text-muted">{kindLabel(column.kind)}</td>
                <td className="num">{column.n_missing ? pct(column.missing_rate) : "0"}</td>
                <td className="num">{int(column.n_unique)}</td>
                <td className="num text-muted max-sm:hidden">{column.stats?.median === undefined ? "–" : num(column.stats.median)}</td>
                <td className="num text-muted max-md:hidden">{column.stats?.skew === undefined ? "–" : num(column.stats.skew)}</td>
                <td className="num text-muted max-md:hidden">{column.outliers ? int(column.outliers.count) : "–"}</td>
                <td className="max-sm:hidden">
                  <span className="flex flex-wrap gap-1">
                    {column.column === target ? <Badge tone="accent">Target</Badge> : null}
                    {column.flags.map((flag) => (
                      <Badge key={flag}>{flagLabel(flag)}</Badge>
                    ))}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 ? <p className="px-4 py-8 text-center text-table text-muted">No column matches.</p> : null}
      </div>
    </div>
  );
}

/** The server files a workbook's sheet name under its delimiter, as "sheet: name". */
const readAs = ({ encoding, delimiter }: { encoding: string; delimiter: string }) =>
  delimiter.startsWith("sheet: ") ? `read from the sheet "${delimiter.slice(7)}"` : `${encoding} encoding`;

export function Overview() {
  const experiment = useExperiment();
  const { dataset, profile, workspace, loadWorkspace, plan, selectedColumn, selectColumn, datasetId } = experiment;
  const [tab, setTab] = useState<"columns" | "rows">("columns");
  const [detailOpen, setDetailOpen] = useState(false);
  useEffect(loadWorkspace, [loadWorkspace]);

  const columns = useMemo(() => profile.data?.columns ?? [], [profile.data]);
  const target = plan.data?.target ?? null;
  const missing = useMemo(
    () => columns.filter((column) => column.n_missing > 0).sort((a, b) => b.missing_rate - a.missing_rate),
    [columns],
  );
  const outlying = useMemo(
    () => columns.filter((column) => column.outliers?.count).sort((a, b) => (b.outliers?.share ?? 0) - (a.outliers?.share ?? 0)),
    [columns],
  );
  const kinds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const column of columns) counts.set(column.kind, (counts.get(column.kind) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [columns]);

  // The column most worth reading first: the emptiest one, else the first.
  const selected = columns.find((column) => column.column === selectedColumn) ?? missing[0] ?? columns[0];
  const health = workspace.data?.baseline_health ?? null;
  const cells = (profile.data?.n_rows ?? 0) * columns.length;
  const missingCells = columns.reduce((sum, column) => sum + column.n_missing, 0);
  const targetProfile = columns.find((column) => column.column === target);
  const leaks = (plan.data?.columns ?? []).filter(
    (column) => column.warning?.kind === "target_leakage" || column.warning?.severity === "critical",
  );
  const pairs = profile.data?.correlated_pairs ?? [];
  const repairs = (dataset.data?.cleaning ?? []).filter((line) => !/nothing needed repairing/i.test(line));

  const choose = (name: string) => {
    selectColumn(name);
    setDetailOpen(true);
  };

  return (
    <Page
      title="Overview"
      headline={health ? `This table scores ${health.score} out of 100` : undefined}
      visual={
        profile.data && columns.length ? (
          <DotColumns
            columns={columns.map((column) => ({ key: column.column, present: 1 - column.missing_rate }))}
            note={
              missing.length ? (
                <p className="text-[17px] leading-[1.5] text-field-soft">
                  Each stack is a column, in file order. Rings are missing values:{" "}
                  {missing.slice(0, 3).map((column, index) => (
                    <span key={column.column}>
                      {index ? ", " : ""}
                      <span className="font-mono text-white">{column.column}</span> {pct(column.missing_rate)}
                    </span>
                  ))}
                  {missing.length > 3 ? `, and ${missing.length - 3} more` : ""}.
                </p>
              ) : (
                <p className="text-[17px] leading-[1.5] text-field-soft">Each stack is a column, in file order. No value is missing.</p>
              )
            }
          />
        ) : undefined
      }
      description={
        dataset.data
          ? `${fileFormat(dataset.data.filename)}, ${bytes(dataset.data.size_bytes)}, ${readAs(dataset.data)}. All figures cover the full dataset unless marked otherwise.`
          : undefined
      }
      actions={
        <ButtonLink variant="primary" href={sectionHref(datasetId, plan.data ? "preprocessing" : "target")}>
          {plan.data ? "Open preprocessing" : "Select target variable"}
        </ButtonLink>
      }
    >
      {profile.error ? (
        <Alert tone="danger" title="The profile could not be read">{profile.error}</Alert>
      ) : !profile.data ? (
        <Loading>Reading the profile</Loading>
      ) : (
        <>
          <MetricStrip
            items={[
              { label: "Rows", value: int(profile.data.n_rows) },
              { label: "Columns", value: int(columns.length) },
              { label: "Numeric", value: columns.filter((column) => column.kind === "numeric").length },
              { label: "Categorical", value: columns.filter((column) => ["categorical", "boolean"].includes(column.kind)).length, note: "Includes boolean" },
              { label: "Missing cells", value: int(missingCells), note: `${pct(missingCells / Math.max(cells, 1))} of all cells` },
              { label: "Duplicate rows", value: int(profile.data.duplicate_rows) },
              {
                label: "Quality issues",
                value: health ? health.issues.length : "…",
                note: health ? `Health rating: ${health.rating}` : "Measuring",
              },
            ]}
          />

          {repairs.length ? (
            <Alert tone="info" title="Repaired while reading the file">
              {repairs.join(" ")}
            </Alert>
          ) : null}

          <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            <Section title="Data quality" note="Six dimensions, each scored 0 to 100" framed>
              {workspace.error ? (
                <Alert tone="danger" title="The health report could not be read">{workspace.error}</Alert>
              ) : health ? (
                <>
                  <DimensionBars health={health} />
                  <p className="mt-3 border-t border-line pt-3 text-label text-muted">
                    The score summarises how the file is formed. It does not predict model performance. Preprocessing recalculates it without the target column, so its starting score can differ.
                  </p>
                  <div className="mt-2">
                    <HealthFormula health={health} />
                  </div>
                </>
              ) : (
                <Skeleton className="h-64" />
              )}
            </Section>

            <div className="space-y-5">
              <Section title="Issues" framed>
                {health ? (
                  health.issues.length || leaks.length || pairs.length ? (
                    <ul className="space-y-2.5">
                      {leaks.map((column) => (
                        <li key={column.column}>
                          <Alert tone="danger" title={<>Possible target leakage: <span className="font-mono">{column.column}</span></>}>
                            {technical(column.warning?.message ?? "")}
                          </Alert>
                        </li>
                      ))}
                      {health.issues.map((issue) => (
                        <li key={issue.label}>
                          <Alert tone={issue.severity === "info" ? "info" : "warn"} title={issue.label}>
                            {issue.text}
                          </Alert>
                        </li>
                      ))}
                      {pairs.slice(0, 5).map((pair) => (
                        <li key={pair.columns?.join("|")} className="text-table text-muted">
                          <span className="font-mono text-text">{pair.columns?.[0]}</span> and <span className="font-mono text-text">{pair.columns?.[1]}</span> are highly correlated
                          ({num(pair.correlation)}).
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-table text-muted">No quality dimension needs attention.</p>
                  )
                ) : (
                  <Skeleton className="h-16" />
                )}
                <p className="mt-3 text-label text-faint">
                  {plan.data
                    ? leaks.length
                      ? `Leakage was assessed against ${plan.data.target}.`
                      : `Leakage check against ${plan.data.target}: no column was flagged.`
                    : "Target leakage is assessed once a target variable is selected."}
                </p>
              </Section>
              <Section title="Column types" framed>
                <RankedBars
                  label="Number of columns by type"
                  mono={false}
                  items={kinds.map(([kind, count]) => ({ key: kind, label: kindLabel(kind), value: count, display: String(count) }))}
                />
              </Section>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-2 xl:grid-cols-3">
            <Section title="Missing values by column" note="Share of rows, 0 to 100%" framed>
              {missing.length ? (
                <>
                  <RankedBars
                    label="Share of rows missing, by column"
                    max={1}
                    onSelect={choose}
                    items={missing.slice(0, 10).map((column) => ({
                      key: column.column,
                      label: column.column,
                      title: column.column,
                      value: column.missing_rate,
                      display: `${pct(column.missing_rate)}, ${int(column.n_missing)}`,
                      selected: selected?.column === column.column,
                    }))}
                  />
                  <p className="mt-2 text-label text-faint">
                    {missing.length > 10 ? `${missing.length - 10} more columns have missing values. ` : ""}
                    {columns.length - missing.length} columns are complete.
                  </p>
                </>
              ) : (
                <p className="text-table text-muted">All {columns.length} columns are complete.</p>
              )}
            </Section>
            <Section title="Outliers by column" note="Share of rows outside the interquartile-range bounds" framed>
              {outlying.length ? (
                <RankedBars
                  label="Share of rows that are outliers, by column"
                  max={Math.max(0.2, outlying[0].outliers?.share ?? 0)}
                  onSelect={choose}
                  items={outlying.slice(0, 10).map((column) => ({
                    key: column.column,
                    label: column.column,
                    title: column.column,
                    value: column.outliers?.share ?? 0,
                    display: `${pct(column.outliers?.share ?? 0)}, ${int(column.outliers?.count ?? 0)}`,
                    selected: selected?.column === column.column,
                  }))}
                />
              ) : (
                <p className="text-table text-muted">No numeric column has values outside its bounds.</p>
              )}
            </Section>
            <Section
              title="Target distribution"
              note={target ? <span className="font-mono">{target}</span> : undefined}
              framed
              className="lg:max-xl:col-span-2"
            >
              {targetProfile ? (
                <Distribution profile={targetProfile} />
              ) : (
                <div className="space-y-3">
                  <p className="text-table text-muted">No target variable is selected yet.</p>
                  <ButtonLink size="sm" href={sectionHref(datasetId, "target")}>Select target variable</ButtonLink>
                </div>
              )}
            </Section>
          </div>

          <section aria-label="Columns and rows">
            <Tabs
              label="Data view"
              value={tab}
              onChange={setTab}
              options={[
                { value: "columns", label: "Columns", count: columns.length },
                { value: "rows", label: "Rows" },
              ]}
            />
            <div className="mt-7">
              {tab === "rows" ? (
                workspace.data ? (
                  <div className="overflow-hidden"><RowTable workspace={workspace.data} originalOnly /></div>
                ) : (
                  <Loading>Opening the rows</Loading>
                )
              ) : (
                <MasterDetail
                  detailLabel="Column details"
                  detailOpen={detailOpen}
                  onBack={() => setDetailOpen(false)}
                  master={<FeatureTable columns={columns} target={target} selected={selected?.column ?? null} onSelect={choose} />}
                  detail={
                    selected ? (
                      <>
                        <div className="px-5 pt-6 pb-2 md:px-7">
                          <h3 className="font-mono text-[24px] leading-[30px] font-semibold break-all">{selected.column}</h3>
                          <p className="text-label text-muted">
                            {kindLabel(selected.kind)}, stored as <span className="font-mono">{selected.dtype}</span>
                            {selected.column === target ? ". Target variable" : ""}
                          </p>
                          {selected.flags.length ? (
                            <p className="mt-1 text-label text-warn">{selected.flags.map(flagLabel).join(". ")}</p>
                          ) : null}
                        </div>
                        <ColumnEvidence profile={selected} />
                      </>
                    ) : (
                      <p className="p-4 text-table text-muted">Select a column to inspect it.</p>
                    )
                  }
                />
              )}
            </div>
          </section>
        </>
      )}
    </Page>
  );
}
