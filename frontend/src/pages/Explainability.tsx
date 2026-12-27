/**
 * How the selected model reaches its answers: one real row first, then every column over
 * many rows, then how far to trust it.
 */


import { useMemo } from "react";
import type { Explanation, Run, ShapDetail } from "../api";
import { DotField, type DotGroup } from "../components/DotField";
import { RunNotice } from "../components/RunNotice";
import { useResultsState } from "../components/useResultsState";
import { Alert, KeyValues, Section } from "../components/ui";
import { useExperiment } from "../experiment/context";
import { shapDetail } from "../explain/shap";
import { int, pct, plural } from "../lib/format";
import { groupBySource } from "../lib/importance";
import { Page } from "../shell/AppShell";
import { ExampleSection } from "./explainability/Example";
import { OverallSection } from "./explainability/Overall";
import { RankedWorkspace } from "./explainability/Ranked";

function Trust({ explanation }: { explanation: Explanation & ShapDetail }) {
  const { background, permutation } = explanation;
  return (
    <Section title="How far to trust this">
      <div className="grid gap-x-14 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)]">
        <ul className="max-w-[80ch] list-disc space-y-2 pl-5 text-body text-muted">
          <li>This describes what the model does. It does not show that a column causes the outcome.</li>
          <li>Columns that move together share the credit, so either one alone can look weaker than it is.</li>
          <li>Swapping in values from other rows can create combinations that never occur in real life.</li>
          <li>The starting point depends on which training rows were sampled, and every push is measured from it.</li>
          <li>Columns with close values should not be read as ranked.</li>
          {explanation.exact ? null : <li>There are too many columns to try every order, so the pushes are estimates. Each row's table gives their standard errors.</li>}
          {explanation.overview.rows < 100 && explanation.sampled ? (
            <li>Only {plural(explanation.overview.rows, "row")} fitted in the time allowed for this model, so the overall ranking is rough.</li>
          ) : null}
        </ul>
        <div className="panel px-5 py-3 md:px-7">
          <KeyValues
            items={[
              { label: "Model", value: explanation.label ?? "–" },
              { label: "Method", value: explanation.exact ? "SHAP, exact" : "SHAP, estimated", note: explanation.exact ? "Every set of columns, for this background" : `${explanation.pairs} pairs of column orders per row` },
              { label: "Background", value: `${int(background.rows)} of ${int(background.available)}`, note: "Training rows the starting point averages" },
              { label: "Overall ranking", value: `${int(explanation.overview.rows)} of ${int(explanation.n_rows_available ?? explanation.overview.rows)}`, note: "Held-out rows, picked at random" },
              ...(permutation ? [{ label: "Permutation importance", value: `${int(permutation.rows)} rows`, note: `Each column shuffled ${plural(permutation.repeats, "time")}` }] : []),
              { label: "Time taken", value: `${explanation.seconds?.toFixed(1) ?? "–"} s` },
            ]}
          />
        </div>
      </div>
    </Section>
  );
}

function Workspace({ explanation, run }: { explanation: Explanation & ShapDetail; run: Run }) {
  const total = explanation.columns.reduce((sum, one) => sum + one.mean_abs, 0);
  const top = explanation.columns[0];
  return (
    <>
      <ExampleSection explanation={explanation} target={run.target} />
      {top && total > 0 && top.mean_abs / total >= 0.6 ? (
        <Alert tone="warn" title={<><span className="font-mono">{top.column}</span> accounts for {pct(top.mean_abs / total, 0)} of the model's movement</>}>
          When one column dominates, check that its value would be known at prediction time. If it would not, it is target leakage.
        </Alert>
      ) : null}
      <OverallSection explanation={explanation} run={run} />
      <Trust explanation={explanation} />
    </>
  );
}

const SHARE_LOOKS: Pick<DotGroup, "tone" | "hollow">[] = [{ tone: "gold" }, { tone: "soft" }, { tone: "white" }];

export function Explainability() {
  const { explanation, board, run } = useExperiment();
  const state = useResultsState({ section: "explainability", needs: "explain", ready: board !== null || explanation !== null });
  const ready = run && explanation?.status === "succeeded" ? { run, explanation } : null;
  const detail = shapDetail(ready?.explanation ?? null);
  const shares = useMemo(() => {
    if (!ready) return [];
    const positive = groupBySource(ready.explanation.features ?? [], ready.run.feature_schema.feature_sources).filter((row) => row.value > 0);
    const total = positive.reduce((sum, row) => sum + row.value, 0);
    return positive.map((row) => ({ key: row.key, share: row.value / total }));
  }, [ready?.run, ready?.explanation]); // eslint-disable-line react-hooks/exhaustive-deps
  const rest = shares.slice(SHARE_LOOKS.length).reduce((sum, row) => sum + row.share, 0);
  return (
    <Page
      title="Explainability"
      headline={shares.length ? `${shares[0].key} matters most, at ${pct(shares[0].share, 0)}` : undefined}
      description={
        ready ? (
          <>
            What {ready.explanation.label ?? "the selected model"} relies on to predict <span className="font-mono text-text">{ready.run.target}</span>. It shows what the
            model uses, not what causes the outcome.
          </>
        ) : undefined
      }
      visual={
        shares.length ? (
          <DotField
            unit="percent"
            note={`One dot is about 1% of the ${detail ? "average push" : "measured importance"}, by source column.`}
            groups={[
              ...shares.slice(0, SHARE_LOOKS.length).map((row, index) => ({
                key: row.key,
                label: <span className="font-mono">{row.key}</span>,
                count: Math.max(1, Math.round(row.share * 100)),
                display: pct(row.share, 0),
                ...SHARE_LOOKS[index],
              })),
              ...(rest > 0
                ? [{ key: "every other column", label: plural(shares.length - SHARE_LOOKS.length, "other column"), count: Math.max(1, Math.round(rest * 100)), display: pct(rest, 0), tone: "soft" as const, hollow: true }]
                : []),
            ]}
          />
        ) : undefined
      }
      {...state}
    >
      <RunNotice section="explainability" />
      {ready && detail ? (
        <Workspace key={ready.run.id} explanation={detail} run={ready.run} />
      ) : ready ? (
        <RankedWorkspace key={ready.run.id} explanation={ready.explanation} run={ready.run} />
      ) : (
        <Alert tone="warn" title="No explanation is available for this run">
          {explanation?.reason ?? "The models were trained, but no explanation was stored."}
        </Alert>
      )}
    </Page>
  );
}
