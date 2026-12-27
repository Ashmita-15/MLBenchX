/**
 * The ranked list on its own: results stored before individual rows were explained, and
 * runs where SHAP values could not be used.
 *
 * SHAP values and permutation importance answer different questions, so every heading and
 * unit here is chosen from `is_shap`, which is true only when Shapley values were computed.
 */

import { useMemo, useState } from "react";
import type { Explanation, Run } from "../../api";
import { RankedBars } from "../../components/bars";
import { MasterDetail } from "../../components/MasterDetail";
import { Alert, Button, KeyValues, MetricStrip, SearchInput, Section, Segmented, SubHeading } from "../../components/ui";
import { useExperiment } from "../../experiment/context";
import { int, metricLabel, pct, plural, signed } from "../../lib/format";
import { groupBySource } from "../../lib/importance";
import { sectionHref } from "../../lib/router";
import { ColumnContext } from "./ColumnContext";

const INITIAL = 20;

export function RankedWorkspace({ explanation, run }: { explanation: Explanation; run: Run }) {
  const { board, activity, train, pinned, datasetId } = useExperiment();
  const [view, setView] = useState<"grouped" | "features">("grouped");
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);

  const sources = run.feature_schema.feature_sources;
  const features = useMemo(() => explanation.features ?? [], [explanation]);
  const grouped = useMemo(() => groupBySource(features, sources), [features, sources]);
  const flat = useMemo(
    () => [...features].sort((a, b) => b.value - a.value).map((one) => ({ key: one.feature, value: one.value, features: [one] })),
    [features],
  );
  const rows = view === "grouped" ? grouped : flat;
  const matching = rows.filter((row) => row.key.toLowerCase().includes(query.trim().toLowerCase()));
  const shown = all ? matching : matching.slice(0, INITIAL);
  const selected = rows.find((row) => row.key === chosen) ?? rows[0];
  const total = rows.reduce((sum, row) => sum + Math.max(0, row.value), 0);
  const share = (value: number) => (total > 0 ? Math.max(0, value) / total : 0);

  const measure = explanation.is_shap ? "Mean absolute SHAP value" : "Permutation importance";
  // Results stored before the metric was recorded were measured with scikit-learn's own
  // default score, which is accuracy for a classifier and R² for a regressor.
  const metric = explanation.permutation ? metricLabel(explanation.permutation.metric) : run.task.includes("class") ? "accuracy" : "R²";
  const meaning = explanation.is_shap
    ? "The average size of each feature's contribution to the model's output, over the rows sampled. It has no direction."
    : `How much ${metric} falls when a feature's values are shuffled. Values near or below zero mean shuffling made no measurable difference. These are not SHAP values.`;

  const top = grouped[0];
  const groupedTotal = grouped.reduce((sum, row) => sum + Math.max(0, row.value), 0);
  const topShare = top && groupedTotal > 0 ? Math.max(0, top.value) / groupedTotal : 0;

  const column = selected ? (view === "grouped" ? selected.key : (sources?.[selected.key] ?? selected.key)) : null;
  return (
    <>
      {explanation.explanation_version ? null : (
        <Alert
          tone="info"
          title="This result has no example rows"
          action={
            pinned ? undefined : (
              <Button
                size="sm"
                disabled={activity !== "idle"}
                onClick={() => {
                  void train({ force: true });
                  window.location.hash = sectionHref(datasetId, "execution");
                }}
              >
                Train again
              </Button>
            )
          }
        >
          This run was explained before row-by-row explanations were added. Train again to get one.
        </Alert>
      )}
      <MetricStrip
        items={[
          { label: "Model", value: explanation.label ?? "–", note: board?.selection ? "Recommended model" : "Best held-out score" },
          { label: "Method", value: explanation.is_shap ? "SHAP" : "Permutation", note: explanation.method_label },
          { label: "Rows used", value: int(explanation.n_rows_used ?? 0), note: explanation.n_rows_available ? `of ${int(explanation.n_rows_available)} available` : undefined },
          { label: "Features", value: explanation.n_features ?? features.length, note: `From ${plural(grouped.length, "source column")}` },
        ]}
      />
      {topShare >= 0.6 ? (
        <Alert tone="warn" title={<><span className="font-mono">{top.key}</span> accounts for {pct(topShare, 0)} of measured importance</>}>
          When one column dominates, check that its value would be known at prediction time. If it would not, it is target leakage.
        </Alert>
      ) : null}

      <MasterDetail
        detailLabel="Feature inspector"
        detailOpen={detailOpen}
        onBack={() => setDetailOpen(false)}
        master={
          <Section title={measure} note={meaning} framed>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              {explanation.explanation_version ? null : <Segmented
                label="Grouping"
                value={view}
                onChange={(next) => {
                  setView(next);
                  setChosen(null);
                }}
                options={[
                  { value: "grouped", label: "By source column" },
                  { value: "features", label: "By model feature" },
                ]}
              />}
              <SearchInput value={query} onChange={setQuery} label="Search features" />
            </div>
            <RankedBars
              label={`${measure} by ${view === "grouped" ? "source column" : "model feature"}`}
              onSelect={(key) => {
                setChosen(key);
                setDetailOpen(true);
              }}
              items={shown.map((row) => ({
                key: row.key,
                label: row.key,
                title: row.key,
                value: row.value,
                display: row.value.toFixed(4),
                selected: row === selected,
              }))}
            />
            {shown.length === 0 ? <p className="py-6 text-center text-table text-muted">No feature matches.</p> : null}
            {matching.length > INITIAL ? (
              <Button size="sm" className="mt-3" onClick={() => setAll(!all)}>
                {all ? `Show top ${INITIAL}` : `Show all ${matching.length}`}
              </Button>
            ) : null}
            {view === "grouped" ? (
              <p className="mt-3 text-label text-faint">
                A source column's value is the sum over the features encoded from it.
              </p>
            ) : null}
          </Section>
        }
        detail={
          selected ? (
            <>
              <div className="px-5 pt-6 pb-2 md:px-7">
                <h2 className="font-mono text-[24px] leading-[30px] font-semibold break-all">{selected.key}</h2>
                <p className="text-label text-muted">
                  {view === "features" && column !== selected.key ? <>Encoded from <span className="font-mono">{column}</span></> : "Source column"}
                </p>
              </div>
              <section className="px-5 py-5 md:px-7">
                <KeyValues
                  items={[
                    { label: measure, value: explanation.is_shap ? selected.value.toFixed(4) : signed(selected.value, 4) },
                    { label: "Share of the total", value: pct(share(selected.value)), note: "Of positive importance across all features" },
                    { label: "Rank", value: `${rows.indexOf(selected) + 1} of ${rows.length}` },
                  ]}
                />
              </section>
              {view === "grouped" && selected.features.length > 1 ? (
                <section className="border-t border-line px-5 py-5 md:px-7">
                  <SubHeading>Encoded features</SubHeading>
                  <RankedBars
                    label={`Importance of the features encoded from ${selected.key}`}
                    items={selected.features.map((one) => ({ key: one.feature, label: one.feature, title: one.feature, value: one.value, display: one.value.toFixed(4) }))}
                  />
                </section>
              ) : null}
              <ColumnContext column={column} run={run} />
            </>
          ) : null
        }
      />

      <Section title="Limits of this explanation">
        <ul className="max-w-[90ch] list-disc space-y-1 pl-5 text-table text-muted">
          <li>Importance shows what this model uses. It does not show that a feature causes the outcome.</li>
          <li>Correlated features share importance, so either one alone can look weaker than it is.</li>
          <li>These are averages over many rows. They do not explain any single prediction.</li>
          <li>No uncertainty was measured for these values, so close ranks should not be read as a real difference.</li>
          {explanation.fallback_reason ? <li>{explanation.fallback_reason}</li> : null}
          {explanation.sampling_note ? <li>{explanation.sampling_note}</li> : null}
        </ul>
      </Section>
    </>
  );
}
