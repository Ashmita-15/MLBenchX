/**
 * The step-level pipeline: switches, options, the generated Python and its sandbox.
 *
 * This is a separate configuration from the versioned plan. The plan decides column by
 * column; this applies one method per step and lets the reader edit the code itself.
 */

import { Check, Code2, Download, Play, Shield } from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  type Compilation,
  type Health,
  type HistoryItem,
  type ImpactReport,
  type PipelineConfig,
  type Severity,
  type StepId,
  type StepView,
  type Workspace,
} from "../api";
import { DimensionBars, HealthChange } from "../components/Health";
import { MasterDetail } from "../components/MasterDetail";
import { RowTable } from "../components/RowTable";
import {
  Alert,
  Badge,
  Button,
  Delta,
  Dialog,
  Disclosure,
  EmptyState,
  KeyValues,
  Loading,
  MetricStrip,
  Section,
  Spinner,
  Status,
  StatusIcon,
  SubHeading,
  Tabs,
  Toggle,
  type StatusKind,
} from "../components/ui";
import { narrate } from "../explain/narrative";
import { describeStep, findStepInCode, headline, perColumnLegend } from "../explain/steps";
import { Term } from "../explain/Term";
import { dateTime, duration, int } from "../lib/format";
import { DotField } from "../components/DotField";
import { Page } from "../shell/AppShell";
import { openCodeWindow } from "../workspace/codeWindow";
import { loadEditor } from "../workspace/loadEditor";
import { StepOptions } from "../workspace/StepOptions";
import { useExperiment } from "../experiment/context";
import { useWorkspaceSession } from "../workspace/useWorkspaceSession";
import { technical } from "../lib/wording";

/** Used only when the browser refuses the editor its own window. */
const CodeDialog = lazy(() => loadEditor().then((m) => ({ default: m.CodeDialog })));

const DOWNLOADS = [
  { key: "processed", label: "Processed dataset", note: "CSV", compiled: true },
  { key: "original", label: "Original dataset", note: "CSV", compiled: false },
  { key: "code", label: "Python pipeline", note: "pipeline.py", compiled: false },
  { key: "config", label: "Pipeline configuration", note: "JSON", compiled: false },
  { key: "report", label: "Health report", note: "Markdown", compiled: true },
  { key: "project", label: "Complete project", note: "ZIP", compiled: true },
];

/** Severity always describes the step being off, because that is what is measured. */
const SEVERITY: Record<Severity, { off: string; on: string; tone: "neutral" | "info" | "warn" | "danger" }> = {
  none: { off: "No effect on this dataset", on: "Nothing to change in this dataset", tone: "neutral" },
  low: { off: "Minor effect", on: "Addresses a minor issue", tone: "info" },
  moderate: { off: "Moderate effect", on: "Addresses a moderate issue", tone: "warn" },
  high: { off: "Significant effect", on: "Addresses a significant issue", tone: "warn" },
  blocking: { off: "Model training will fail", on: "Needed before a model can be trained", tone: "danger" },
};

const STEP_STATUS: Record<StepView["status"], { kind: StatusKind; label: string }> = {
  active: { kind: "done", label: "Changes this dataset" },
  idle: { kind: "idle", label: "No effect here" },
  off: { kind: "idle", label: "Off" },
};

/**
 * What one step does here, as shown. The server compares class counts whatever the
 * target is, so for a regression target it reports every distinct number as a class;
 * those facts are left out. A step set to report only is not said to change anything.
 */
function readStep(step: StepView, regression: boolean, rows: number) {
  const inapplicable = step.id === "imbalance" && regression && step.enabled;
  const reportOnly = step.id === "imbalance" && step.options.action === "report";
  const state = STEP_STATUS[step.status];
  return {
    inapplicable,
    state:
      step.status !== "active" ? state
      : inapplicable ? STEP_STATUS.idle
      : reportOnly ? { kind: "idle" as const, label: "Reports only" }
      : state,
    measured: inapplicable ? "Applies to classification targets only" : headline(step, rows),
    summary: inapplicable ? "This plan predicts a number, so there are no classes to balance." : technical(step.summary),
  };
}

function ImpactDialog({
  report,
  loading,
  onConfirm,
  onCancel,
}: {
  report: ImpactReport | null;
  loading: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const enabling = report?.enabling ?? false;
  return (
    <Dialog
      open={loading || report !== null}
      onClose={onCancel}
      title={report ? `${enabling ? "Enable" : "Disable"} ${report.label}?` : "Measuring the impact"}
      footer={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant={report?.severity === "blocking" && !enabling ? "danger" : "primary"} disabled={!report} onClick={onConfirm}>
            {enabling ? "Enable step" : "Disable step"}
          </Button>
        </>
      }
    >
      {report ? (
        <div className="space-y-3">
          <Badge tone={SEVERITY[report.severity].tone}>{enabling ? SEVERITY[report.severity].on : SEVERITY[report.severity].off}</Badge>
          {/* The server words the consequences for the step being off, whichever way the
              switch is moving, so the lead-in has to say which state they describe. */}
          <p className="text-table text-muted">{enabling ? "While this step is off:" : "With this step off:"}</p>
          <ul className="list-disc space-y-1 pl-5 text-body">
            {report.consequences.map((line) => <li key={line}>{technical(line)}</li>)}
          </ul>
          <KeyValues
            items={[
              {
                label: "Dataset health",
                value:
                  report.projected_score === null ? (
                    <span className="text-danger">This configuration does not run</span>
                  ) : (
                    <>{report.current_score} → {report.projected_score} {report.delta === null ? null : <Delta value={report.delta} />}</>
                  ),
                note: "Measured by running the pipeline both ways",
              },
            ]}
          />
        </div>
      ) : (
        <Loading>Running the pipeline both ways</Loading>
      )}
    </Dialog>
  );
}

function StepInspector({
  step,
  regression,
  workspace,
  onConfigChange,
  onJump,
}: {
  step: StepView;
  regression: boolean;
  workspace: Workspace;
  onConfigChange: (next: PipelineConfig) => void;
  onJump: (line: number) => void;
}) {
  const { inapplicable, summary } = readStep(step, regression, workspace.dataset.rows);
  const facts = inapplicable ? [] : describeStep(step);
  const legend = perColumnLegend(step.id);
  const perColumn = Object.entries(step.facts.per_column ?? {});
  // Found by searching the current code, so the link is absent rather than wrong when a
  // step is off or hand-edited code has no section for it.
  const line = findStepInCode(workspace.code, step.label);
  return (
    <>
      <div className="px-5 pt-6 pb-2 md:px-7">
        <h2 className="font-display text-[24px] leading-[30px] font-semibold">{step.label}</h2>
        <p className="text-table text-muted">{summary}</p>
      </div>
      <section className="px-5 py-5 md:px-7">
        <SubHeading>Options</SubHeading>
        <StepOptions step={step} config={workspace.config} onChange={onConfigChange} />
      </section>
      {facts.length ? (
        <section className="border-t border-line px-5 py-5 md:px-7">
          <SubHeading>Measured on this dataset</SubHeading>
          <KeyValues items={facts.map((fact) => ({ label: <Term name={fact.term}>{fact.label}</Term>, value: fact.value, note: fact.meaning }))} />
        </section>
      ) : null}
      {perColumn.length && legend ? (
        <section className="border-t border-line px-5 py-5 md:px-7">
          <SubHeading><Term name={legend.term}>{legend.heading}</Term></SubHeading>
          <KeyValues
            items={perColumn.map(([column, value]) => ({
              label: <span className="font-mono">{column}</span>,
              value: `${int(value)} ${legend.unit}${value === 1 ? "" : "s"}`,
            }))}
          />
        </section>
      ) : null}
      <section className="border-t border-line px-5 py-5 md:px-7">
        <SubHeading>Method</SubHeading>
        <p className="text-table text-muted">{technical(step.explanation)}</p>
        {line === null ? null : (
          <Button size="sm" className="mt-2" onClick={() => onJump(line)}>
            <Code2 size={13} aria-hidden /> Show in code, line {line}
          </Button>
        )}
      </section>
    </>
  );
}

function Changes({ compilation }: { compilation: Compilation }) {
  const { result } = compilation;
  const moments = narrate(result.steps);
  const after = compilation.health_after as Health;
  const split = result.split;
  return (
    <div className="space-y-5">
      <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="What each step changed">
        <table className="table">
          <thead>
            <tr><th scope="col">Step</th><th scope="col">Result</th><th scope="col" className="num">Rows</th><th scope="col" className="num">Columns</th><th scope="col">Columns affected</th></tr>
          </thead>
          <tbody>
            {moments.map((moment) => (
              <tr key={moment.key}>
                <td className="font-medium whitespace-nowrap">{moment.title}</td>
                <td className="min-w-64 text-muted">{technical(moment.action)}</td>
                <td className="num">{moment.rowsDelta ? <Delta value={moment.rowsDelta} /> : "–"}</td>
                <td className="num">{moment.columnsDelta ? `${moment.columnsDelta > 0 ? "+" : ""}${moment.columnsDelta}` : "–"}</td>
                <td className="max-w-72 truncate font-mono text-muted" title={moment.touched.join(", ")}>{moment.touched.join(", ") || "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        {result.comparison ? (
          <Section title="Health by dimension" note="Hollow marker original, solid marker processed. Health does not predict model accuracy." framed>
            <HealthChange comparison={result.comparison} />
          </Section>
        ) : null}
        {after.dimensions ? (
          <Section title="Processed data in detail" framed>
            <DimensionBars health={after} />
            {after.class_balance?.imbalanced ? (
              <div className="mt-3"><Alert tone="warn" title={`Class imbalance ${after.class_balance.ratio}:1`}>{after.class_balance.summary}</Alert></div>
            ) : null}
          </Section>
        ) : null}
      </div>
      {split?.train_rows != null && split.test_rows != null ? (
        <Section title="Train/test split" note="Reported by the script as it ran. Rows were set aside before any value was measured." framed>
          <KeyValues
            columns={2}
            items={[
              { label: "Training rows", value: int(split.train_rows) },
              { label: "Test rows", value: int(split.test_rows) },
              { label: "Strategy", value: split.stratified ? "Stratified" : "Random" },
              { label: "Seed", value: split.seed ?? "–" },
            ]}
          />
        </Section>
      ) : null}
    </div>
  );
}

function Logs({ compilation, onJump }: { compilation: Compilation; onJump: (line: number) => void }) {
  const error = compilation.error;
  return (
    <div className="space-y-3">
      {error ? (
        <Alert
          tone="danger"
          title={<span className="font-mono">{error.type}: {error.message}</span>}
          action={error.line ? <Button size="sm" onClick={() => onJump(error.line ?? 1)}>Go to line {error.line}</Button> : undefined}
        >
          {error.cause ? <p>Likely cause: {error.cause}</p> : null}
          {error.suggestion ? <p>Suggestion: {error.suggestion}</p> : null}
        </Alert>
      ) : null}
      <ol className="panel max-h-[28rem] overflow-auto p-5 font-mono text-label" data-scroll tabIndex={0} aria-label="Compilation output">
        {compilation.logs.map((entry, index) => (
          <li key={index} className="flex gap-3 whitespace-pre-wrap">
            <span className="tnum w-7 shrink-0 text-right text-faint">{index + 1}</span>
            <span>{entry.text}</span>
          </li>
        ))}
      </ol>
      {error?.traceback ? (
        <Disclosure summary="Full traceback">
          <pre className="panel overflow-x-auto p-5 font-mono text-label text-muted" data-scroll tabIndex={0}>{error.traceback}</pre>
        </Disclosure>
      ) : null}
    </div>
  );
}

const HISTORY_KIND: Record<string, string> = { created: "Created", config: "Options", code: "Code edit", compile: "Compilation", restore: "Restored", retargeted: "Target" };

function EditHistory({ workspace, onRestore }: { workspace: Workspace; onRestore: (id: number) => void }) {
  const [entries, setEntries] = useState<HistoryItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    api
      .history(workspace.id)
      .then((items) => live && setEntries(items))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [workspace.id, workspace.updated_at]);
  if (failed) return <Alert tone="danger">The edit history could not be read.</Alert>;
  if (!entries) return <Loading>Reading history</Loading>;
  return (
    <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Pipeline edit history">
      <table className="table">
        <thead><tr><th scope="col">Time</th><th scope="col">Type</th><th scope="col">Change</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {entries.map((entry, index) => (
            <tr key={entry.id}>
              <td className="whitespace-nowrap text-muted">{dateTime(entry.created_at)}</td>
              <td className="whitespace-nowrap">{HISTORY_KIND[entry.kind] ?? entry.kind}</td>
              <td className="min-w-64">{entry.summary}</td>
              <td className="text-right">
                {index === 0 ? <span className="text-label text-faint">Current</span> : entry.restorable ? <Button size="sm" onClick={() => onRestore(entry.id)}>Restore</Button> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type View = "changes" | "rows" | "logs" | "history";

export function Pipeline() {
  const { datasetId, plan } = useExperiment();
  const session = useWorkspaceSession(datasetId);
  const { workspace, loadError, compiling, compile, changeConfig, requestJump } = session;

  const [selected, setSelected] = useState<StepId | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [view, setView] = useState<View>("changes");
  const [sandboxOpen, setSandboxOpen] = useState(false);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [codeDialogOpen, setCodeDialogOpen] = useState(false);
  const codeWindow = useRef<Window | null>(null);

  const [pending, setPending] = useState<{ step: StepId; enabled: boolean } | null>(null);
  const [impact, setImpact] = useState<ImpactReport | null>(null);
  /** Numbers each impact request, so an answer to a cancelled one is ignored. */
  const question = useRef(0);

  const applyToggle = useCallback(
    (step: StepId, enabled: boolean) => {
      if (!workspace) return;
      void changeConfig({ ...workspace.config, [step]: { ...workspace.config[step], enabled } } as PipelineConfig);
    },
    [changeConfig, workspace],
  );

  const requestToggle = async (step: StepId, enabled: boolean) => {
    if (!workspace) return;
    const ask = ++question.current;
    setPending({ step, enabled });
    setImpact(null);
    try {
      const report = await api.previewImpact(workspace.id, step, enabled);
      if (ask === question.current) setImpact(report);
    } catch {
      // A warning that could not be computed must not block the change itself, but one the
      // reader has already cancelled must not go ahead either.
      if (ask !== question.current) return;
      closeImpact();
      applyToggle(step, enabled);
    }
  };
  const closeImpact = () => {
    question.current += 1;
    setPending(null);
    setImpact(null);
  };

  /** A window of its own if the browser allows one, the dialog if not. */
  const openCode = useCallback(() => {
    if (codeWindow.current && !codeWindow.current.closed) {
      codeWindow.current.focus();
      return;
    }
    codeWindow.current = openCodeWindow(datasetId);
    setCodeDialogOpen(codeWindow.current === null);
  }, [datasetId]);

  const jump = (line: number) => {
    const open = codeDialogOpen || Boolean(codeWindow.current && !codeWindow.current.closed);
    if (!open) openCode();
    requestJump(line);
    // An editor that is still loading misses the first request, so it is repeated.
    if (!open) [300, 900, 1800].forEach((delay) => setTimeout(() => requestJump(line), delay));
  };

  const latest = workspace?.latest_compilation ?? null;
  const failedId = latest?.status === "error" ? latest.id : null;
  useEffect(() => {
    if (failedId) setView("logs");
  }, [failedId]);

  if (!workspace) {
    return (
      <Page title="Pipeline" headline={loadError ? "The pipeline could not be opened" : "Opening the pipeline"} description={loadError ?? undefined} fill />
    );
  }

  const step = workspace.steps.find((one) => one.id === selected) ?? workspace.steps.find((one) => one.status === "active") ?? workspace.steps[0];
  const compiled = latest?.status === "success";
  // Restoring an old entry restores its target too, which can differ from the plan's.
  const sameTarget = !plan.data || workspace.config.target === plan.data.target;
  const regression = sameTarget && plan.data?.task === "regression";
  const comparison = compiled ? latest.result.comparison : undefined;

  const compileButton = (
    <Button variant="primary" disabled={compiling} onClick={() => void compile()}>
      {compiling ? <Spinner /> : <Play size={13} aria-hidden />} {compiling ? "Compiling" : "Compile"}
    </Button>
  );

  return (
    <Page
      title="Pipeline"
      headline={
        workspace.code_is_authoritative
          ? "Your edited code is in charge"
          : `${workspace.steps.filter((one) => one.enabled).length} of ${workspace.steps.length} steps are on`
      }
      visual={
        <DotField
          unit="step"
          groups={(["done", "idle", "off"] as const).map((kind) => ({
            key: kind,
            label: { done: "change this dataset", idle: "on, with nothing to change", off: "off" }[kind],
            count: workspace.steps.filter((one) =>
              kind === "off" ? !one.enabled : one.enabled && (readStep(one, regression, workspace.dataset.rows).state.kind === "done") === (kind === "done"),
            ).length,
            tone: kind === "done" ? "gold" : "soft",
            hollow: kind === "off",
          }))}
        />
      }
      description="One method per step, with editable Python. Compiling here does not change the preprocessing plan or its runs."
      stickyActions={compileButton}
      actions={
        <>
          <Button variant="ghost" onClick={() => setSandboxOpen(true)}><Shield size={14} aria-hidden /> {workspace.sandbox.label}</Button>
          <Button onClick={() => setDownloadsOpen(true)}><Download size={14} aria-hidden /> Downloads</Button>
          <Button onClick={openCode}><Code2 size={14} aria-hidden /> Edit code</Button>
          {compileButton}
        </>
      }
    >
      {loadError ? <Alert tone="danger">{loadError}</Alert> : null}
      {compiling ? (
        <div className="panel px-5 py-5 md:px-7" role="status">
          <p className="text-table">Running the pipeline in the sandbox. It reports its output when it ends.</p>
          <div className="indeterminate relative mt-2 h-1 overflow-hidden rounded-[2px]" />
        </div>
      ) : null}
      {workspace.code_is_authoritative ? (
        <Alert tone="warn" title="Your edited code is what runs" action={<Button size="sm" onClick={openCode}>Open code</Button>}>
          The switches and options describe the pipeline the code was generated from. They do not change edited code.
        </Alert>
      ) : null}
      {plan.data && !sameTarget ? (
        <Alert tone="warn" title="This pipeline has a different target from the plan">
          It is set to <span className="font-mono">{workspace.config.target ?? "no target"}</span>, from a restored entry. The plan predicts{" "}
          <span className="font-mono">{plan.data.target}</span>. Reopening this dataset sets it back to the plan's target.
        </Alert>
      ) : null}
      {workspace.has_uncompiled_changes && latest ? (
        <Alert tone="info" title="Changes not compiled yet">Results below are from the previous compilation.</Alert>
      ) : null}

      <MetricStrip
        items={[
          { label: "Original health", value: comparison ? comparison.score.before : workspace.baseline_health.score, note: "Uploaded file" },
          { label: "Processed health", value: comparison ? <>{comparison.score.after} <span className="text-table"><Delta value={comparison.score.delta} /></span></> : "–", note: comparison ? undefined : "Compile to measure" },
          { label: "Rows", value: comparison ? `${int(comparison.rows.before)} → ${int(comparison.rows.after)}` : int(workspace.dataset.rows) },
          { label: "Columns", value: comparison ? `${comparison.columns.before} → ${comparison.columns.after}` : workspace.dataset.columns },
          {
            label: "Last compilation",
            value: latest ? <span className="text-section"><Status kind={compiled ? "done" : "failed"}>{compiled ? "Succeeded" : "Failed"}</Status></span> : "–",
            note: latest ? `${duration(latest.duration_ms)}, from the ${latest.source === "editor" ? "edited code" : "pipeline"}` : "Not compiled",
          },
        ]}
      />

      <MasterDetail
        wide
        detailLabel="Step inspector"
        detailOpen={detailOpen}
        onBack={() => setDetailOpen(false)}
        master={
          <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Pipeline steps">
            <table className="table">
              <thead>
                <tr><th scope="col" className="num">#</th><th scope="col">Step</th><th scope="col" className="max-md:hidden">Measured on this dataset</th><th scope="col" className="max-sm:hidden">Status</th><th scope="col">Enabled</th></tr>
              </thead>
              <tbody>
                {workspace.steps.map((one, index) => {
                  const { state, measured } = readStep(one, regression, workspace.dataset.rows);
                  return (
                    <tr
                      key={one.id}
                      data-selectable
                      data-selected={one.id === step.id}
                      className="cursor-pointer"
                      onClick={() => {
                        setSelected(one.id);
                        setDetailOpen(true);
                      }}
                    >
                      <td className="num text-faint">{index + 1}</td>
                      <td><button type="button" aria-pressed={one.id === step.id} className={`text-left font-medium ${one.enabled ? "" : "text-muted"}`}>{one.label}</button></td>
                      <td className="text-muted max-md:hidden">{measured ?? "–"}</td>
                      <td className="whitespace-nowrap max-sm:hidden"><Status kind={state.kind}>{state.label}</Status></td>
                      <td onClick={(event) => event.stopPropagation()}>
                        {one.locked ? (
                          <span className="whitespace-nowrap text-label text-faint" title="Every other step depends on the column types">Always on</span>
                        ) : (
                          <Toggle checked={one.enabled} disabled={pending !== null || compiling} onChange={(next) => void requestToggle(one.id, next)} label={`${one.enabled ? "Disable" : "Enable"} ${one.label}`} />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        }
        detail={<StepInspector step={step} regression={regression} workspace={workspace} onConfigChange={(next) => void changeConfig(next)} onJump={jump} />}
      />

      <section aria-label="Compilation results">
        <Tabs
          label="Compilation results"
          value={view}
          onChange={setView}
          options={[
            { value: "changes", label: "Changes" },
            { value: "rows", label: "Rows" },
            { value: "logs", label: "Output" },
            { value: "history", label: "Edit history" },
          ]}
        />
        <div className="mt-7">
          {view === "rows" ? (
            <div className="overflow-hidden"><RowTable workspace={workspace} /></div>
          ) : view === "history" ? (
            <EditHistory workspace={workspace} onRestore={(id) => void session.restore(id)} />
          ) : !latest ? (
            <div className="panel"><EmptyState title="Not compiled yet">Compile the pipeline to see what each step changes.</EmptyState></div>
          ) : view === "logs" ? (
            <Logs compilation={latest} onJump={jump} />
          ) : compiled ? (
            <Changes compilation={latest} />
          ) : (
            <Alert tone="danger" title="The last compilation failed" action={<Button size="sm" onClick={() => setView("logs")}>Open output</Button>}>{latest.error?.message}</Alert>
          )}
        </div>
      </section>

      <ImpactDialog
        report={pending ? impact : null}
        loading={pending !== null && impact === null}
        onCancel={closeImpact}
        onConfirm={() => {
          if (pending) applyToggle(pending.step, pending.enabled);
          closeImpact();
        }}
      />

      <Dialog open={downloadsOpen} onClose={() => setDownloadsOpen(false)} title="Downloads" footer={<Button onClick={() => setDownloadsOpen(false)}>Close</Button>}>
        <ul className="divide-y divide-line">
          {DOWNLOADS.map((item) => (
            <li key={item.key} className="flex items-center justify-between gap-3 py-2 text-body">
              {item.compiled && !compiled ? (
                <><span className="text-faint">{item.label}</span><span className="text-label text-faint">Compile first</span></>
              ) : (
                <><a className="text-accent hover:underline" href={api.downloadUrl(workspace.id, item.key)} download>{item.label}</a><span className="text-label text-faint">{item.note}</span></>
              )}
            </li>
          ))}
        </ul>
      </Dialog>

      <Dialog open={sandboxOpen} onClose={() => setSandboxOpen(false)} title="How edited code runs" footer={<Button onClick={() => setSandboxOpen(false)}>Close</Button>}>
        <p className="text-body">{workspace.sandbox.detail}</p>
        <ul className="mt-3 space-y-1.5 text-table">
          {([["Network access", workspace.sandbox.network_blocked, "Blocked"], ["Filesystem isolation", workspace.sandbox.filesystem_isolated, "Enforced"]] as const).map(([label, enforced, word]) => (
            <li key={label} className="flex items-center gap-2">
              {enforced ? <Check size={14} className="text-good" aria-hidden /> : <StatusIcon kind="warning" />}
              <span>{label}</span>
              <span className={`ml-auto ${enforced ? "text-good" : "text-warn"}`}>{enforced ? word : "Not enforced"}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-label text-faint">Memory, CPU time and wall-clock limits apply on every platform. A run that exceeds them is stopped and reported.</p>
      </Dialog>

      {codeDialogOpen ? (
        <Suspense fallback={null}>
          <CodeDialog
            workspace={workspace}
            compiling={compiling}
            jumpToLine={session.jumpToLine}
            error={session.marker}
            onCodeChange={session.saveCode}
            onReset={session.resetCode}
            onCompile={compile}
            onClose={() => setCodeDialogOpen(false)}
            onPopOut={() => {
              setCodeDialogOpen(false);
              openCode();
            }}
          />
        </Suspense>
      ) : null}
    </Page>
  );
}
