/** Every plan version and every run made from one. Nothing here changes either. */

import { useEffect, useState } from "react";
import { api, type Leaderboard, type Plan, type Run } from "../api";
import { FoldStrips } from "../components/DotField";
import { MasterDetail } from "../components/MasterDetail";
import { RunPlanButton } from "../components/RunDialog";
import { Alert, Badge, ButtonLink, EmptyState, KeyValues, Loading, Section, Status, SubHeading, Tabs, type StatusKind } from "../components/ui";
import { useExperiment } from "../experiment/context";
import { actionLabel, dateTime, duration, int, metricLabel, plural, score } from "../lib/format";
import { bestOf } from "../lib/models";
import { sectionHref } from "../lib/router";
import { Page } from "../shell/AppShell";

const RUN_STATUS: Record<Run["status"], { kind: StatusKind; label: string }> = {
  queued: { kind: "queued", label: "Queued" },
  running: { kind: "running", label: "Running" },
  succeeded: { kind: "done", label: "Completed" },
  failed: { kind: "failed", label: "Failed" },
};

// Leaderboards and stored plan versions never change, so each is read once.
const boards = new Map<string, Leaderboard | null>();
const plans = new Map<string, Plan>();

/** The stored results of finished runs, filled in as they arrive. */
function useBoards(runs: Run[]): Map<string, Leaderboard | null> {
  const [, refresh] = useState(0);
  const wanted = runs.filter((run) => run.artifacts.includes("models")).map((run) => run.id).join(",");
  useEffect(() => {
    let live = true;
    void (async () => {
      const missing = wanted.split(",").filter((id) => id && !boards.has(id));
      for (let at = 0; at < missing.length && live; at += 4) {
        await Promise.all(
          missing.slice(at, at + 4).map(async (id) => boards.set(id, await api.readModels(id).catch(() => null))),
        );
        if (live) refresh((count) => count + 1);
      }
    })();
    return () => {
      live = false;
    };
  }, [wanted]);
  return boards;
}

function RunsTable({ runs, currentVersion }: { runs: Run[]; currentVersion: number | null }) {
  const { datasetId } = useExperiment();
  const results = useBoards(runs);
  return (
    <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Runs">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Started</th>
            <th scope="col">Status</th>
            <th scope="col">Plan</th>
            <th scope="col" className="max-md:hidden">Target</th>
            <th scope="col">Selected model</th>
            <th scope="col" className="num">CV mean ± SD</th>
            <th scope="col" className="num">Held-out</th>
            <th scope="col" className="num max-md:hidden">Files</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => {
            const board = results.get(run.id);
            const best = bestOf(board);
            const status = RUN_STATUS[run.status];
            const trained = run.artifacts.includes("models");
            return (
              <tr key={run.id}>
                <td className="whitespace-nowrap">
                  {dateTime(run.created_at)}
                  <span className="block text-label text-faint">{run.duration_ms ? `Preprocessed in ${duration(run.duration_ms)}` : ""}</span>
                </td>
                <td><Status kind={status.kind}>{status.label}</Status>{run.error ? <span className="block max-w-64 text-label text-danger">{run.error.message}</span> : null}</td>
                <td className="whitespace-nowrap">v{run.plan_version} {run.plan_version === currentVersion ? <Badge tone="accent">Current</Badge> : null}</td>
                <td className="max-md:hidden"><span className="font-mono">{run.target}</span><span className="block text-label text-faint">{run.task}</span></td>
                <td>
                  {best ? best.label : trained ? (results.has(run.id) ? "Not readable" : "…") : <span className="text-faint">Not trained</span>}
                  {board && best ? <span className="block text-label text-faint">{board.selection?.basis === "cv" ? "By cross-validation" : "By held-out score"}, {metricLabel(board.primary_metric)}</span> : null}
                </td>
                <td className="num whitespace-nowrap">{best?.cv_mean != null ? `${score(best.cv_mean, 3)} ± ${score(best.cv_std, 3)}` : "–"}</td>
                <td className="num">{best?.primary_metric_value != null ? score(best.primary_metric_value, 3) : "–"}</td>
                <td className="num max-md:hidden">{run.artifacts.length || "–"}</td>
                <td>
                  <span className="flex justify-end gap-1.5">
                    {trained ? <ButtonLink size="sm" href={sectionHref(datasetId, "evaluation", run.id)}>Results</ButtonLink> : null}
                    <ButtonLink size="sm" variant={trained ? "ghost" : "secondary"} href={sectionHref(datasetId, "execution", run.id)}>Execution</ButtonLink>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function VersionDetail({ version }: { version: number }) {
  const { datasetId, plan } = useExperiment();
  const key = `${datasetId}:${version}`;
  const [, refresh] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const stored = plan.data?.version === version ? plan.data : plans.get(key);
  useEffect(() => {
    if (stored) return;
    let live = true;
    setError(null);
    api
      .readPlan(datasetId, version)
      .then((data) => {
        plans.set(key, data);
        if (live) refresh((count) => count + 1);
      })
      .catch((caught) => live && setError(caught instanceof Error ? caught.message : "That version could not be read."));
    return () => {
      live = false;
    };
  }, [datasetId, key, stored, version]);

  if (error) return <div className="p-4"><Alert tone="danger">{error}</Alert></div>;
  if (!stored) return <div className="p-4"><Loading>Reading plan v{version}</Loading></div>;
  return (
    <>
      <div className="px-5 pt-6 pb-2 md:px-7">
        <h3 className="font-display text-[24px] leading-[30px] font-semibold">Plan v{stored.version}</h3>
        <p className="text-label text-muted">Read only. Saved versions are never changed.</p>
      </div>
      <section className="px-5 py-5 md:px-7">
        <KeyValues
          items={[
            { label: "Target", value: <span className="font-mono">{stored.target}</span> },
            { label: "Task", value: stored.task },
            { label: "Scaler", value: stored.options.scaler },
            { label: "Outliers", value: stored.options.outliers },
            { label: "Seed", value: stored.options.seed },
          ]}
        />
      </section>
      <section className="border-t border-line px-5 py-5 md:px-7">
        <SubHeading>Transformations</SubHeading>
        <table className="w-full text-table">
          <tbody>
            {stored.columns.map((column) => (
              <tr key={column.column} className="border-b border-line last:border-b-0">
                <th scope="row" className="max-w-40 truncate py-2 text-left font-mono font-normal" title={column.column}>{column.column}</th>
                <td className="py-2 pl-3 text-right">
                  {column.column === stored.target ? "Target variable" : actionLabel(column.action)}
                  {column.overridden ? <span className="ml-1.5 text-accent">override</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}

export function History() {
  const { runs, plan, pendingCount, datasetId } = useExperiment();
  const [tab, setTab] = useState<"runs" | "plans">("runs");
  const current = plan.data?.version ?? null;
  const [chosen, setChosen] = useState<number | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const versions = [...(plan.data?.versions ?? [])].sort((a, b) => b.version - a.version);
  const selected = chosen ?? current;

  // Only runs that answer the same question with the same metric can share a scale.
  const results = useBoards(runs);
  const trained = runs.flatMap((run) => {
    const board = results.get(run.id);
    const best = bestOf(board);
    return board && best?.cv_mean != null && best.cv_scores?.length ? [{ run, board, best, mean: best.cv_mean, folds: best.cv_scores }] : [];
  });
  const alike = trained.filter((one) => one.run.target === trained[0].run.target && one.board.primary_metric === trained[0].board.primary_metric).slice(0, 6);

  return (
    <Page
      title="History"
      headline={runs.length ? `${plural(runs.length, "run")} of ${plural(new Set(runs.map((run) => run.plan_version)).size, "plan version")}` : undefined}
      description={
        alike.length
          ? `The selected model of ${alike.length === 1 ? "the trained run" : `the latest ${alike.length} comparable runs`}, predicting ${alike[0].run.target}. Nothing on this page changes a saved plan or run.`
          : "Every plan version and every run made from one. Nothing on this page changes either."
      }
      visual={
        alike.length ? (
          <FoldStrips
            metric={metricLabel(alike[0].board.primary_metric)}
            rows={alike.map((one) => ({ key: one.run.id, label: `Plan v${one.run.plan_version}, ${one.best.label}`, folds: one.folds, mean: one.mean, lead: one === alike[0] }))}
          />
        ) : undefined
      }
      actions={plan.data ? <RunPlanButton /> : undefined}
    >
      {pendingCount ? (
        <Alert tone="warn" title={`${plural(pendingCount, "unsaved change")} to plan v${current}`} action={<ButtonLink size="sm" href={sectionHref(datasetId, "preprocessing")}>Review changes</ButtonLink>}>
          Unsaved changes are not part of any version or run.
        </Alert>
      ) : null}
      <div>
        <Tabs
          label="History views"
          value={tab}
          onChange={setTab}
          options={[
            { value: "runs", label: "Runs", count: runs.length },
            { value: "plans", label: "Plan versions", count: versions.length },
          ]}
        />
        <div className="mt-7">
          {plan.loading ? (
            <Loading>Reading history</Loading>
          ) : tab === "runs" ? (
            runs.length ? (
              <RunsTable runs={runs} currentVersion={current} />
            ) : (
              <div className="panel"><EmptyState title="No runs yet">Runs of any plan version are listed here with their results.</EmptyState></div>
            )
          ) : versions.length ? (
            <MasterDetail
              detailLabel="Plan version"
              detailOpen={detailOpen}
              onBack={() => setDetailOpen(false)}
              master={
                <Section title="Saved plan versions" note="Saving an edit or choosing a target adds a version">
                  <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Plan versions">
                    <table className="table">
                      <thead>
                        <tr>
                          <th scope="col">Version</th>
                          <th scope="col">Created</th>
                          <th scope="col">Origin</th>
                          <th scope="col" className="num">Overrides</th>
                          <th scope="col">Executed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {versions.map((version) => {
                          const made = runs.filter((run) => run.plan_version === version.version);
                          const done = made.filter((run) => run.status === "succeeded").length;
                          const failed = made.filter((run) => run.status === "failed").length;
                          return (
                            <tr
                              key={version.id}
                              data-selectable
                              data-selected={version.version === selected}
                              className="cursor-pointer"
                              onClick={() => {
                                setChosen(version.version);
                                setDetailOpen(true);
                              }}
                            >
                              <td className="whitespace-nowrap">
                                <button type="button" aria-pressed={version.version === selected} className="mr-1.5 font-medium">v{version.version}</button>
                                {version.version === current ? <Badge tone="accent">Current</Badge> : null}
                              </td>
                              <td className="whitespace-nowrap text-muted">{dateTime(version.created_at)}</td>
                              <td className="text-muted">{version.origin === "edited" ? "Edited" : "Generated"}</td>
                              <td className="num">{int(version.n_overridden)}</td>
                              <td>
                                {made.length === 0 ? <span className="text-faint">Never run</span> : (
                                  <>
                                    {done ? `${done} completed` : ""}
                                    {done && failed ? ", " : ""}
                                    {failed ? <span className="text-danger">{failed} failed</span> : null}
                                    {!done && !failed ? "In progress" : ""}
                                  </>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </Section>
              }
              detail={selected === null ? null : <VersionDetail key={selected} version={selected} />}
            />
          ) : (
            <div className="panel"><EmptyState title="No plan yet" action={<ButtonLink variant="primary" href={sectionHref(datasetId, "target")}>Select target variable</ButtonLink>}>A plan is generated once a target variable is selected.</EmptyState></div>
          )}
        </div>
      </div>
    </Page>
  );
}
