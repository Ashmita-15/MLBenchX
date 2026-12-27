/**
 * The preprocessing workspace: every column's transformation on the left, the evidence
 * for the selected one on the right, and what the whole plan does to dataset health.
 */

import { ExternalLink, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  api,
  type ColumnPlan,
  type ColumnProfile,
  type PlanAction,
  type PlanHealthPreview,
  type PlanOptions,
  type PlanWarning,
} from "../api";
import { AdvisorSummary } from "../components/AdvisorSummary";
import { CodeViewer } from "../components/CodeViewer";
import { ColumnEvidence } from "../components/ColumnEvidence";
import { DotField } from "../components/DotField";
import { DimensionBars, HealthChange, HealthFormula } from "../components/Health";
import { MasterDetail } from "../components/MasterDetail";
import { RunPlanButton } from "../components/RunDialog";
import {
  Alert,
  Badge,
  Button,
  ButtonLink,
  Delta,
  EmptyState,
  KeyValues,
  Loading,
  MetricStrip,
  SearchInput,
  Section,
  Select,
  Spinner,
  SubHeading,
  Tabs,
} from "../components/ui";
import { useExperiment } from "../experiment/context";
import { usePlanHealth } from "../experiment/usePlanHealth";
import { MISSING, describeTransformation } from "../explain/mechanism";
import { actionLabel, dateTime, int, kindLabel, num, pct, plural } from "../lib/format";
import { sectionHref } from "../lib/router";
import { technical } from "../lib/wording";
import { Page } from "../shell/AppShell";
import { codeWindowUrl, openCodeWindow } from "../workspace/codeWindow";

type Tab = "columns" | "health" | "options" | "code" | "advisor";

const isTarget = (column: ColumnPlan) => column.alternatives.length === 0 && column.action === "passthrough";

const PROVENANCE: Record<ColumnPlan["provenance"], string> = {
  measured: "Measured from training rows",
  advised: "Advisor suggestion, checked against the data",
  overridden: "Your override",
};

// ---------------------------------------------------------------------------------
// Transformation table
// ---------------------------------------------------------------------------------

const FILTERS = [
  { value: "all", label: "All columns" },
  { value: "transformed", label: "Transformed" },
  { value: "dropped", label: "Dropped" },
  { value: "warnings", label: "With warnings" },
  { value: "changed", label: "Overridden or unsaved" },
] as const;
type Filter = (typeof FILTERS)[number]["value"];

function TransformationTable({
  columns,
  edits,
  selected,
  onSelect,
}: {
  columns: ColumnPlan[];
  edits: Record<string, PlanAction>;
  selected: string | null;
  onSelect: (name: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const shown = columns.filter((column) => {
    if (!column.column.toLowerCase().includes(query.trim().toLowerCase())) return false;
    const action = edits[column.column] ?? column.action;
    if (filter === "transformed") return !["keep", "drop", "passthrough"].includes(action);
    if (filter === "dropped") return action === "drop";
    if (filter === "warnings") return Boolean(column.warning);
    if (filter === "changed") return column.overridden || column.column in edits;
    return true;
  });

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <SearchInput value={query} onChange={setQuery} label="Search columns" />
        <Select value={filter} onChange={setFilter} label="Filter columns" options={[...FILTERS]} />
        <span className="tnum ml-auto text-label text-faint" role="status">{shown.length} of {columns.length} columns</span>
      </div>
      <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Transformations">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Column</th>
              <th scope="col" className="max-md:hidden">Type</th>
              <th scope="col" className="num">Missing</th>
              <th scope="col" className="num">Distinct</th>
              <th scope="col">Transformation</th>
              <th scope="col" className="max-xl:hidden">Rationale</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((column) => {
              const pending = edits[column.column];
              const here = column.column === selected;
              return (
                <tr key={column.column} data-selectable data-selected={here} className="cursor-pointer" onClick={() => onSelect(column.column)}>
                  <td className="max-w-44">
                    <button type="button" aria-pressed={here} className="block max-w-full truncate text-left font-mono" title={column.column}>
                      {column.column}
                    </button>
                  </td>
                  <td className="text-muted max-md:hidden">{kindLabel(column.kind)}</td>
                  <td className="num">{Number(column.stats.n_missing) ? pct(Number(column.stats.missing_rate)) : "0"}</td>
                  <td className="num">{num(column.stats.n_unique)}</td>
                  <td>
                    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span className={`whitespace-nowrap ${pending === "drop" || (!pending && column.action === "drop") ? "text-muted" : ""}`}>
                        {isTarget(column) ? "Target variable" : actionLabel(pending ?? column.action)}
                      </span>
                      {pending ? (
                        <Badge tone="warn">Unsaved</Badge>
                      ) : column.overridden ? (
                        <Badge tone="accent">Override</Badge>
                      ) : column.provenance === "advised" ? (
                        <Badge>Advisor</Badge>
                      ) : null}
                      {column.warning && column.warning.severity !== "info" ? (
                        <Badge tone={column.warning.severity === "critical" ? "danger" : "warn"}>
                          {column.warning.severity === "critical" ? "Leakage risk" : "Review"}
                        </Badge>
                      ) : null}
                    </span>
                  </td>
                  <td className="max-w-md text-muted max-xl:hidden">
                    <span className="line-clamp-2">{technical(column.reason)}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {shown.length === 0 ? <p className="px-4 py-8 text-center text-table text-muted">No column matches.</p> : null}
      </div>
      <p className="mt-2 text-label text-faint">
        Missing and distinct counts are from the training rows, which is what each decision was made on.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------
// Column inspector
// ---------------------------------------------------------------------------------

function TransformationExample({ column, profile, options }: { column: ColumnPlan; profile?: ColumnProfile; options: PlanOptions }) {
  const shape = describeTransformation(column, profile, options);
  if (!shape) return null;
  const { outputs, mappings, note, truncated } = shape;
  const wide = outputs.length > 4;
  return (
    <section className="border-t border-line px-5 py-5 md:px-7">
      <SubHeading aside={outputs.length ? plural(outputs.length, "output column") : "No output column"}>
        Before and after
      </SubHeading>
      {mappings.length ? (
        <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Example values">
          <table className="w-full text-table">
            <thead>
              <tr className="border-b border-line text-label text-faint">
                <th scope="col" className="py-2 text-left font-medium">Raw value</th>
                {wide ? (
                  <th scope="col" className="py-2 pl-3 text-right font-medium">Encoded columns</th>
                ) : (
                  outputs.map((output) => (
                    <th key={output} scope="col" className="py-2 pl-3 text-right font-mono font-medium">{output}</th>
                  ))
                )}
              </tr>
            </thead>
            <tbody>
              {mappings.map((row) => (
                <tr key={row.from} className="border-b border-line last:border-b-0">
                  <th scope="row" className={`max-w-40 truncate py-2 text-left font-mono font-normal ${row.from === MISSING ? "text-warn" : ""}`} title={row.from}>
                    {row.from}
                  </th>
                  {wide ? (
                    <td className="tnum py-2 pl-3 text-right font-mono whitespace-nowrap">{row.to.join(" ")}</td>
                  ) : (
                    row.to.map((value, index) => (
                      <td key={index} className={`tnum py-1 pl-3 text-right font-mono ${value === "0" ? "text-faint" : ""}`}>{value}</td>
                    ))
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {wide ? (
        <p className="mt-1.5 font-mono text-label break-words text-faint">
          {outputs.slice(0, 8).join(", ")}
          {outputs.length > 8 ? `, and ${outputs.length - 8} more` : ""}
        </p>
      ) : null}
      {truncated ? (
        <p className="mt-1.5 text-label text-warn">
          Only the most frequent values are listed, so codes for a column with more categories may differ from these.
        </p>
      ) : null}
      {note ? <p className="mt-1.5 text-label text-muted">{note}</p> : null}
    </section>
  );
}

function ColumnWarning({ warning, reason, dropped }: { warning: PlanWarning; reason: string; dropped: boolean }) {
  // The planner often stores the rationale again as the warning. Say it once.
  const repeated = warning.message.trim() === reason.trim();
  if (repeated && !warning.suggestion) return null;
  return (
    <Alert
      tone={warning.severity === "critical" ? "danger" : warning.severity === "warn" ? "warn" : "info"}
      title={warning.severity === "critical" ? "Possible target leakage" : repeated ? undefined : technical(warning.message)}
    >
      {/* The stored suggestion is about restoring a dropped column, so it stops applying
          once the column is back in. */}
      {warning.severity === "critical" && !dropped
        ? "This column is included. If its value is not known at prediction time, the scores will not hold on new data."
        : warning.suggestion}
    </Alert>
  );
}

function ColumnInspector({
  column,
  profile,
  options,
  pending,
  actions,
  onChange,
  onShowCode,
  canShowCode,
  disabled,
}: {
  column: ColumnPlan;
  profile: ColumnProfile | undefined;
  options: PlanOptions;
  pending: PlanAction | undefined;
  actions: PlanAction[];
  onChange: (action: PlanAction) => void;
  onShowCode: () => void;
  canShowCode: boolean;
  disabled: boolean;
}) {
  const action = pending ?? column.action;
  const target = isTarget(column);
  // The current action is always offered, so a plan can always be left as it is.
  const choices = [...new Set<PlanAction>([column.action, ...actions])].map((value) => ({ value, label: actionLabel(value) }));

  return (
    <>
      <div className="px-5 pt-6 pb-2 md:px-7">
        <h2 className="font-mono text-[24px] leading-[30px] font-semibold break-all">{column.column}</h2>
        <p className="text-label text-muted">
          {kindLabel(column.kind)}, stored as <span className="font-mono">{column.dtype}</span>
          {column.original_name && column.original_name !== column.column ? (
            <>, originally <span className="font-mono">{column.original_name}</span></>
          ) : null}
        </p>
      </div>

      <section className="space-y-3 px-5 py-5 md:px-7">
        <div>
          <SubHeading>Feature transformation</SubHeading>
          {target ? (
            <p className="text-table">Target variable. It is never transformed as a feature.</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={action}
                options={choices}
                disabled={disabled}
                onChange={onChange}
                label={`Transformation for ${column.column}`}
                className="min-w-52 flex-1"
              />
              {pending ? (
                <Button size="sm" onClick={() => onChange(column.action)}>
                  <RotateCcw size={13} aria-hidden /> Undo
                </Button>
              ) : null}
            </div>
          )}
          {pending ? (
            <p className="mt-1.5 text-label text-warn">
              Unsaved. The saved plan uses {actionLabel(column.action).toLowerCase()}.
            </p>
          ) : null}
        </div>
        {target ? null : (
          <div>
            <SubHeading>Transformation rationale</SubHeading>
            <p className="text-table text-muted">
              {pending
                ? "This is your choice. The plan has no measured rationale for it."
                : technical(column.reason)}
            </p>
            {column.advisor_reason && !pending ? (
              <p className="mt-1.5 text-table text-muted">
                <span className="font-medium text-text">Advisor: </span>
                {column.advisor_reason}{" "}
                {column.provenance === "advised" ? "This suggestion set the transformation." : "It did not change the measured decision."}
              </p>
            ) : null}
            {column.overridden || pending ? (
              <p className="mt-1.5 text-label text-faint">
                No measurement isolates the effect of one column's transformation. Compare whole plans by running them.
              </p>
            ) : null}
          </div>
        )}
        {column.warning ? <ColumnWarning warning={column.warning} reason={column.reason} dropped={action === "drop"} /> : null}
      </section>

      {target ? null : <TransformationExample column={{ ...column, action }} profile={profile} options={options} />}

      <div className="border-t border-line">
        <ColumnEvidence profile={profile} plan={column} />
      </div>

      <section className="border-t border-line px-5 py-5 md:px-7">
        <SubHeading>Provenance</SubHeading>
        <KeyValues
          items={[
            { label: "Decision source", value: pending ? "Unsaved override" : PROVENANCE[column.provenance] },
            { label: "Rows used", value: `${num(column.stats.rows_measured)} training rows` },
            ...(target || action === "drop"
              ? []
              : [{ label: "Missing-value indicator", value: column.add_indicator ? "Added" : "Not added" }]),
            ...(column.rare_categories.length
              ? [{ label: "Rare categories grouped", value: int(column.rare_categories.length), note: column.rare_categories.slice(0, 8).join(", ") }]
              : []),
          ]}
        />
        <Button size="sm" className="mt-2" disabled={!canShowCode} onClick={onShowCode}>
          Show in generated Python
        </Button>
        {canShowCode ? null : <p className="mt-1 text-label text-faint">Available once this plan version has been run.</p>}
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------------
// Other tabs
// ---------------------------------------------------------------------------------

function HealthTab({ preview, updating, error, pending }: { preview: PlanHealthPreview | null; updating: boolean; error: string | null; pending: number }) {
  if (error) return <Alert tone="danger" title="Health could not be measured">{error}</Alert>;
  if (!preview) return <Loading>Running the plan to measure health</Loading>;
  if (!preview.ok || !preview.comparison || !preview.after) {
    return <Alert tone="danger" title="This combination of transformations cannot run">{preview.error}</Alert>;
  }
  const { comparison, after } = preview;
  const lost = comparison.dimensions.filter((dimension) => dimension.delta < -0.05);
  return (
    <div className={`space-y-5 ${updating ? "opacity-60" : ""}`} aria-busy={updating}>
      <Alert tone="info" title="Two different scopes">
        Original is the uploaded file. Prepared is the training partition after this plan
        {pending ? `, with ${plural(pending, "unsaved change")}` : ""}. Health describes how the data is formed. A higher
        score does not mean a more accurate model.
        {preview.sampled ? ` Measured on a sample of ${int(preview.sample_rows)} rows.` : ""}
      </Alert>
      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="Change by dimension" note="Hollow marker original, solid marker prepared" framed>
          <HealthChange comparison={comparison} />
          {lost.some((dimension) => dimension.key === "uniqueness") ? (
            <p className="mt-3 text-label text-muted">
              Uniqueness often falls after encoding: rows that differed only in a dropped identifier become identical.
            </p>
          ) : null}
        </Section>
        <Section title="Prepared data in detail" framed>
          <DimensionBars health={after} />
          <div className="mt-3 border-t border-line pt-3"><HealthFormula health={after} /></div>
        </Section>
      </div>
    </div>
  );
}

const SCALERS: { value: PlanOptions["scaler"]; label: string }[] = [
  { value: "standard", label: "Standard (mean 0, SD 1)" },
  { value: "minmax", label: "Min-max (0 to 1)" },
  { value: "robust", label: "Robust (median and IQR)" },
  { value: "none", label: "No scaling" },
];

function OptionsTab() {
  const { plan, optionEdits, setOption, activity } = useExperiment();
  if (!plan.data) return null;
  const saved = plan.data.options;
  const options = { ...saved, ...optionEdits };
  const locked = activity !== "idle";
  const row = "grid gap-x-6 gap-y-1.5 border-b border-line py-3 last:border-b-0 md:grid-cols-[minmax(0,1fr)_16rem] md:items-center";
  const edited = (key: keyof PlanOptions) => (key in optionEdits ? <Badge tone="warn">Unsaved</Badge> : null);
  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <Section title="Plan-wide options" framed>
        <div className={row}>
          <div>
            <span className="flex items-center gap-2 text-table font-medium">Feature scaling {edited("scaler")}</span>
            <p className="text-label text-muted">Puts numeric columns on a comparable range. Fitted on training rows.</p>
          </div>
          <Select value={options.scaler} disabled={locked} options={SCALERS} onChange={(next) => setOption("scaler", next)} label="Feature scaling" />
        </div>
        <div className={row}>
          <div>
            <span className="flex items-center gap-2 text-table font-medium">Outliers {edited("outliers")}</span>
            <p className="text-label text-muted">Clipping bounds extreme values. Reporting leaves them unchanged.</p>
          </div>
          <Select
            value={options.outliers}
            disabled={locked}
            options={[
              { value: "report", label: "Report only" },
              { value: "clip", label: "Clip to training bounds" },
            ]}
            onChange={(next) => setOption("outliers", next)}
            label="Outlier handling"
          />
        </div>
        <div className={row}>
          <div>
            <span className="flex items-center gap-2 text-table font-medium">Skewed columns {edited("power_transform_skewed")}</span>
            <p className="text-label text-muted">Applies to the columns this plan flags as skewed.</p>
          </div>
          <Select
            value={options.power_transform_skewed ? "on" : "off"}
            disabled={locked}
            options={[
              { value: "off", label: "Leave unchanged" },
              { value: "on", label: "Yeo-Johnson transform" },
            ]}
            onChange={(next) => setOption("power_transform_skewed", next === "on")}
            label="Power transform for skewed columns"
          />
        </div>
      </Section>
      <Section title="Fixed for this plan" note="Set when the plan was generated" framed>
        <KeyValues
          items={[
            { label: "Held-out share", value: pct(saved.test_size) },
            { label: "Random seed", value: <span className="font-mono">{saved.seed}</span> },
            { label: "One-hot limit", value: `${saved.onehot_max_cardinality} categories` },
            { label: "Rare category threshold", value: pct(saved.rare_category_rate) },
            { label: "Missing-value indicators", value: saved.missing_indicators ? "On" : "Off" },
          ]}
        />
      </Section>
    </div>
  );
}

const scripts = new Map<string, string>();

function CodeTab({ column }: { column: string | null }) {
  const { run, plan, datasetId } = useExperiment();
  const available = run?.status === "succeeded" && run.artifacts.includes("script");
  const runId = available ? run.id : null;
  const [code, setCode] = useState<string | null>(runId ? (scripts.get(runId) ?? null) : null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!runId || scripts.has(runId)) return;
    let current = true;
    fetch(api.artifactUrl(runId, "script"))
      .then(async (response) => {
        if (!response.ok) throw new Error("The generated script is no longer stored.");
        const text = await response.text();
        scripts.set(runId, text);
        if (current) setCode(text);
      })
      .catch((caught) => current && setError(caught instanceof Error ? caught.message : "The script could not be read."));
    return () => {
      current = false;
    };
  }, [runId]);

  // The script holds the plan as data, one entry per column, so a column's
  // transformation is the entry that names it.
  const line = useMemo(() => {
    if (!code || !column) return null;
    const at = code.split("\n").findIndex((text) => text.trim() === `"column": ${JSON.stringify(column)},`);
    return at < 0 ? null : at + 1;
  }, [code, column]);

  const edit = (
    <Button
      onClick={() => {
        // A refused pop-up returns null; the editor then opens in this tab.
        if (!openCodeWindow(datasetId)) window.location.href = codeWindowUrl(datasetId);
      }}
    >
      <ExternalLink size={14} aria-hidden /> Edit pipeline code
    </Button>
  );

  if (!available) {
    return (
      <div className="panel">
        <EmptyState title={`No script for plan v${plan.data?.version} yet`} action={edit}>
          A standalone Python script is exported when the plan is run. The pipeline editor holds separate, editable code
          that you can change and compile now.
        </EmptyState>
      </div>
    );
  }
  if (error) return <Alert tone="danger">{error}</Alert>;
  if (!code) return <Loading>Reading the generated script</Loading>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[80ch] text-table text-muted">
          Exported by the run of plan v{run.plan_version}. It reproduces that run on its own. To change code and run it
          here, use the pipeline editor, which keeps its own configuration.
        </p>
        {edit}
      </div>
      <CodeViewer
        code={code}
        filename="pipeline.py"
        downloadHref={api.artifactUrl(run.id, "script")}
        focusLine={line}
        focusLabel={column ?? undefined}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------

export function Preprocessing() {
  const {
    datasetId, plan, planBusy, planError, profile, edits, optionEdits, pendingCount, setAction, discardEdits, saveEdits,
    dismissAdvice, activity, run, pinned, selectedColumn, selectColumn,
  } = useExperiment();
  const [tab, setTab] = useState<Tab>("columns");
  const [detailOpen, setDetailOpen] = useState(false);
  const health = usePlanHealth(plan.data?.id ?? null, edits, optionEdits);
  const byName = useMemo(
    () => new Map((profile.data?.columns ?? []).map((column) => [column.column, column])),
    [profile.data],
  );

  if (plan.loading) return <Page title="Preprocessing" headline="Reading the plan" fill />;
  if (plan.error) return <Page title="Preprocessing" headline="The plan could not be read" description={plan.error} fill />;
  if (!plan.data) {
    return (
      <Page
        title="Preprocessing"
        headline="Choose a target first"
        description="The plan depends on what is being predicted: leakage checks, encodings and the train/held-out split all use the target."
        actions={<ButtonLink variant="primary" href={sectionHref(datasetId, "target")}>Select target variable</ButtonLink>}
        fill
      />
    );
  }

  const current = plan.data;
  const options = { ...current.options, ...optionEdits };
  const features = current.columns.filter((column) => !isTarget(column));
  const kept = features.filter((column) => (edits[column.column] ?? column.action) !== "drop");
  // Start on a column whose transformation has something to show.
  const selected =
    current.columns.find((column) => column.column === selectedColumn) ??
    features.find((column) => column.action.startsWith("impute")) ??
    features.find((column) => column.action.startsWith("encode")) ??
    features[0] ??
    null;
  const comparison = health.preview?.ok ? health.preview.comparison : undefined;
  const saving = planBusy === "saving";
  const canShowCode = !pinned && run?.status === "succeeded" && run.artifacts.includes("script");

  const editButtons = (
    <>
      <Button variant="ghost" disabled={saving} onClick={discardEdits}>Discard</Button>
      <Button disabled={saving || activity !== "idle"} onClick={() => void saveEdits()}>
        {saving ? <Spinner /> : null} Save as new version
      </Button>
    </>
  );

  return (
    <Page
      title="Preprocessing"
      headline={
        kept.length === features.length
          ? `All ${plural(features.length, "column")} kept`
          : `${plural(kept.length, "column")} kept, ${features.length - kept.length} dropped`
      }
      visual={
        <DotField
          unit="row"
          groups={[
            { key: "train", label: "rows to learn from", count: Number(current.prepared.train_rows), tone: "gold" },
            { key: "test", label: "held out for the test", count: Number(current.prepared.test_rows), tone: "white", hollow: true },
          ]}
        />
      }
      description={
        <>
          Plan v{current.version}, {current.origin === "edited" ? "edited" : "generated"} {dateTime(current.created_at)}.
          Predicts <span className="font-mono text-text">{current.target}</span>, {current.task}.
        </>
      }
      stickyActions={pendingCount ? editButtons : <RunPlanButton />}
      actions={
        <>
          {pendingCount ? (
            <>
              <span className="text-table text-warn" role="status">{plural(pendingCount, "unsaved change")}</span>
              {editButtons}
            </>
          ) : null}
          <RunPlanButton />
        </>
      }
    >
      {planError ? <Alert tone="danger" title="The plan was not changed">{planError}</Alert> : null}
      {current.warnings.map((warning) => (
        <Alert key={warning.message} tone={warning.severity === "critical" ? "danger" : warning.severity} title={technical(warning.message)}>
          {warning.suggestion ? technical(warning.suggestion) : null}
        </Alert>
      ))}

      <MetricStrip
        items={[
          {
            label: "Original health",
            value: comparison ? comparison.score.before : "…",
            note: "Without the target",
          },
          {
            label: "Prepared health",
            value: comparison ? comparison.score.after : health.preview && !health.preview.ok ? "–" : "…",
            note: health.updating ? "Measuring" : pendingCount ? "Training rows, with unsaved changes" : "Training rows",
          },
          { label: "Change", value: comparison ? <Delta value={comparison.score.delta} /> : "…", note: "Not a performance forecast" },
          {
            label: "Output features",
            value: health.preview?.ok ? int(health.preview.n_features ?? 0) : "…",
            note: `From ${plural(kept.length, "column")}, after encoding`,
          },
        ]}
      />
      {health.preview && !health.preview.ok ? (
        <Alert tone="danger" title="This combination of transformations cannot run">{health.preview.error}</Alert>
      ) : null}

      <div>
        <Tabs
          label="Preprocessing views"
          value={tab}
          onChange={setTab}
          options={[
            { value: "columns", label: "Columns", count: current.columns.length },
            { value: "health", label: "Health impact" },
            { value: "options", label: "Pipeline options" },
            { value: "code", label: "Generated Python" },
            { value: "advisor", label: "Advisor" },
          ]}
        />
        <div className="mt-7">
          {tab === "columns" ? (
            <MasterDetail
              wide
              detailLabel="Column inspector"
              detailOpen={detailOpen}
              onBack={() => setDetailOpen(false)}
              master={
                <TransformationTable
                  columns={current.columns}
                  edits={edits}
                  selected={selected?.column ?? null}
                  onSelect={(name) => {
                    selectColumn(name);
                    setDetailOpen(true);
                  }}
                />
              }
              detail={
                selected ? (
                  <ColumnInspector
                    column={selected}
                    profile={byName.get(selected.column)}
                    options={options}
                    pending={edits[selected.column]}
                    actions={current.actions_for_kind[selected.kind] ?? selected.alternatives}
                    onChange={(action) => {
                      selectColumn(selected.column);
                      setAction(selected.column, action);
                    }}
                    canShowCode={canShowCode}
                    onShowCode={() => {
                      selectColumn(selected.column);
                      setTab("code");
                    }}
                    disabled={activity !== "idle" || saving}
                  />
                ) : null
              }
            />
          ) : tab === "health" ? (
            <HealthTab {...health} pending={pendingCount} />
          ) : tab === "options" ? (
            <OptionsTab />
          ) : tab === "code" ? (
            <CodeTab column={selected?.column ?? null} />
          ) : (
            <AdvisorSummary advisor={current.advisor} busy={planBusy !== null || activity !== "idle"} onDismiss={() => void dismissAdvice()} />
          )}
        </div>
      </div>
    </Page>
  );
}
