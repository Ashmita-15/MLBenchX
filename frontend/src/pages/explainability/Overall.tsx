/** What matters over many rows, and which way each value pushes. */

import { useState } from "react";
import type { Explanation, Run, ShapDetail } from "../../api";
import { RankedBars } from "../../components/bars";
import { MasterDetail } from "../../components/MasterDetail";
import { Button, Disclosure, KeyValues, SearchInput, Section, Select, SubHeading } from "../../components/ui";
import { shown, unitOf, type Unit } from "../../explain/shap";
import { metricLabel, pct, plural, signed } from "../../lib/format";
import { ColumnContext, INSPECTOR_PART } from "./ColumnContext";

const INITIAL = 12;
/** Under this many rows an average is mostly luck, and the interface says so. */
const FEW = 10;

/** One dot per sampled row, placed by its push and stacked where rows agree. */
function RowDots({ pushes, unit, column }: { pushes: number[]; unit: Unit; column: string }) {
  const [width, slots, top] = [320, 48, 110];
  const low = Math.min(0, ...pushes);
  const high = Math.max(0, ...pushes);
  const span = high - low || 1;
  const slot = width / slots;
  const stacks = new Map<number, number>();
  const placed = pushes.map((push) => {
    const bin = Math.min(slots - 1, Math.floor(((push - low) / span) * slots));
    const level = stacks.get(bin) ?? 0;
    stacks.set(bin, level + 1);
    return { bin, level };
  });
  const rise = Math.min(slot, top / Math.max(...stacks.values(), 1));
  const height = Math.max(...stacks.values(), 1) * rise + slot;
  const zero = ((0 - low) / span) * width;
  const above = pushes.filter((push) => push > 0).length;
  return (
    <figure>
      <svg
        viewBox={`-4 0 ${width + 8} ${height + 2}`}
        className="block w-full"
        role="img"
        aria-label={`${column} raised the output for ${above} of ${pushes.length} rows, by up to ${unit.size(Math.max(0, high))}, and lowered it by up to ${unit.size(Math.abs(low))}.`}
      >
        <line x1={zero} x2={zero} y1={0} y2={height} stroke="var(--color-line-strong)" />
        <line x1={0} x2={width} y1={height} y2={height} stroke="var(--color-line-strong)" />
        {placed.map((dot, index) => (
          <circle key={index} cx={(dot.bin + 0.5) * slot} cy={height - (dot.level + 0.5) * rise - 1} r={slot * 0.42} fill="var(--color-series-1)" fillOpacity={0.75} />
        ))}
      </svg>
      <figcaption className="tnum mt-1 flex justify-between text-label text-faint">
        <span>{low < 0 ? unit.push(low) : "0"}</span>
        <span>{high > 0 ? unit.push(high) : "0"}</span>
      </figcaption>
    </figure>
  );
}

export function OverallSection({ explanation, run }: { explanation: Explanation & ShapDetail; run: Run }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const { columns, output, overview } = explanation;
  const [towards, setTowards] = useState("0");

  const total = columns.reduce((sum, one) => sum + one.mean_abs, 0) || 1;
  const unit = unitOf(output.kind, columns[0]?.mean_abs ?? 0);
  const matching = columns.filter((one) => one.column.toLowerCase().includes(query.trim().toLowerCase()));
  const visible = all ? matching : matching.slice(0, INITIAL);
  const selected = columns.find((one) => one.column === chosen) ?? columns[0];
  const classAt = output.outputs.length > 1 ? Number(towards) : 0;
  const dots = overview.columns.find((one) => one.column === selected?.column)?.push[classAt];
  const metric = metricLabel(explanation.permutation?.metric ?? "the score");
  const shuffled = [...columns].sort((a, b) => b.permutation - a.permutation)[0];
  const outputName = output.outputs.length ? `the ${unit.noun} of ${shown(output.outputs[classAt])}` : "the prediction";
  const shareOf = (value: number) => pct(value / total, 0);

  return (
    <MasterDetail
      wide
      detailLabel="Column inspector"
      detailOpen={detailOpen}
      onBack={() => setDetailOpen(false)}
      master={
        <Section
          title="What matters overall"
          note={`The average size of each column's push over ${plural(overview.rows, "held-out row")}, whichever way it went. Pick a column to see its direction.`}
          framed
        >
          {columns.length > INITIAL ? (
            <div className="mb-4"><SearchInput value={query} onChange={setQuery} label="Search columns" /></div>
          ) : null}
          <RankedBars
            label="Mean absolute SHAP value by column"
            onSelect={(key) => {
              setChosen(key);
              setDetailOpen(true);
            }}
            items={visible.map((one) => ({
              key: one.column,
              label: one.column,
              title: one.column,
              value: one.mean_abs,
              display: unit.size(one.mean_abs),
              selected: one === selected,
            }))}
          />
          {visible.length === 0 ? <p className="py-6 text-center text-table text-muted">No column matches.</p> : null}
          {matching.length > INITIAL ? (
            <Button size="sm" className="mt-3" onClick={() => setAll(!all)}>
              {all ? `Show top ${INITIAL}` : `Show all ${matching.length}`}
            </Button>
          ) : null}
          {shuffled && shuffled !== columns[0] && shuffled.permutation > 0 ? (
            <p className="mt-5 max-w-[70ch] text-table text-muted">
              The two measures disagree on the top column. <span className="font-mono text-text">{columns[0].column}</span> moves the model's output most, but shuffling{" "}
              <span className="font-mono text-text">{shuffled.column}</span> costs it the most {metric}.
            </p>
          ) : null}
          <div className="mt-6 border-t border-line pt-4">
            <Disclosure summary="Compare with permutation importance">
              <p className="mb-3 max-w-[70ch] text-table text-muted">
                Permutation importance is how far {metric} falls when a column is shuffled. It measures lost score, not size of push, so the two can differ.
              </p>
              <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="SHAP and permutation importance by column">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Column</th>
                      <th scope="col" className="num">Mean absolute SHAP</th>
                      <th scope="col" className="num">Share</th>
                      <th scope="col" className="num">Permutation importance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {columns.map((one) => (
                      <tr key={one.column}>
                        <td className="font-mono">{one.column}</td>
                        <td className="num">{unit.size(one.mean_abs)}</td>
                        <td className="num">{shareOf(one.mean_abs)}</td>
                        <td className="num">{signed(one.permutation, 4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Disclosure>
          </div>
        </Section>
      }
      detail={
        selected ? (
          <>
            <div className="px-5 pt-6 pb-2 md:px-7">
              <h2 className="font-mono text-[24px] leading-[30px] font-semibold break-all">{selected.column}</h2>
              {selected.features.length > 1 ? (
                <p className="text-label text-muted">Covers {plural(selected.features.length, "model feature")}: <span className="font-mono">{selected.features.join(", ")}</span></p>
              ) : null}
            </div>
            <section className="px-5 pt-3 pb-5 md:px-7">
              <SubHeading>Which way it pushes</SubHeading>
              {output.outputs.length > 1 ? (
                <Select
                  label="Class"
                  className="mb-3 w-full"
                  value={towards}
                  onChange={setTowards}
                  options={output.outputs.map((one, index) => ({ value: String(index), label: `Towards ${shown(one)}` }))}
                />
              ) : null}
              {selected.effects.length ? (
                <>
                  <p className="mb-3 text-table text-muted">The average push on {outputName}, by value.</p>
                  <RankedBars
                    label={`Average push of ${selected.column} by value`}
                    mono={false}
                    labelWidth="minmax(6.5rem,40%)"
                    items={selected.effects.map((group) => ({
                      key: group.label,
                      title: group.label,
                      label: (
                        <>
                          <span className="block truncate">{group.label}</span>
                          <span className="block text-label text-faint">{plural(group.rows, "row")}{group.rows < FEW ? ", few rows" : ""}</span>
                        </>
                      ),
                      value: group.push[classAt],
                      display: unit.push(group.push[classAt]),
                    }))}
                  />
                </>
              ) : (
                <p className="text-table text-muted">The original values could not be matched, so the push cannot be shown by value.</p>
              )}
            </section>
            {dots ? (
              <section className={INSPECTOR_PART}>
                <SubHeading aside={plural(dots.length, "row")}>Every row's push</SubHeading>
                <RowDots pushes={dots} unit={unit} column={selected.column} />
              </section>
            ) : null}
            <section className={INSPECTOR_PART}>
              <KeyValues
                items={[
                  { label: "Mean absolute SHAP", value: unit.size(selected.mean_abs), note: `${shareOf(selected.mean_abs)} of all columns together` },
                  { label: "Permutation importance", value: signed(selected.permutation, 4), note: `How far ${metric} falls when shuffled` },
                  { label: "Rank by SHAP", value: `${columns.indexOf(selected) + 1} of ${columns.length}` },
                ]}
              />
            </section>
            <ColumnContext column={selected.column} run={run} />
          </>
        ) : null
      }
    />
  );
}
