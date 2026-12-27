/**
 * Choosing what to predict.
 *
 * Candidates are measured from the file by the server; the advisor, when it is on, only
 * rewords them. The order is the server's and no score is shown for it, because a number
 * beside a target would be read as an expected accuracy.
 */

import { useEffect, useMemo, useState } from "react";
import type { ColumnProfile, Problem } from "../api";
import { DotField, DotHistogram, type DotGroup } from "../components/DotField";
import { Distribution } from "../components/charts";
import { MasterDetail } from "../components/MasterDetail";
import { Alert, Badge, Button, ButtonLink, Dialog, KeyValues, Loading, SearchInput, Spinner, SubHeading } from "../components/ui";
import { useExperiment } from "../experiment/context";
import { capitalise, int, kindLabel, num, pct, plural } from "../lib/format";
import { navigate, sectionHref } from "../lib/router";
import { Page } from "../shell/AppShell";

const TASKS: Record<Problem["kind"], string> = {
  binary_classification: "Binary classification",
  multiclass_classification: "Multiclass classification",
  regression: "Regression",
};

const CLASS_LOOKS: Pick<DotGroup, "tone" | "hollow">[] = [
  { tone: "soft" },
  { tone: "gold" },
  { tone: "white" },
  { tone: "coral" },
  { tone: "soft", hollow: true },
];

/** The rows by what they would teach the model to say. */
function TargetDots({ column, problem }: { column: ColumnProfile; problem: Problem }) {
  const histogram = column.histogram;
  if (problem.kind === "regression") {
    return histogram?.kind === "numeric" && histogram.counts.length ? (
      <DotHistogram counts={histogram.counts} from={num(histogram.edges[0])} to={num(histogram.edges.at(-1))} unit="row" />
    ) : null;
  }
  const values = column.top_values.slice(0, CLASS_LOOKS.length);
  const named = values.reduce((sum, one) => sum + one.count, 0);
  return (
    <DotField
      unit="row"
      groups={[
        ...values.map((one, index) => ({ key: one.value, label: <>rows are <span className="font-mono text-white">{one.value}</span></>, count: one.count, ...CLASS_LOOKS[index] })),
        { key: "other classes", label: "rows in other classes", count: column.n_rows - column.n_missing - named, tone: "white" as const, hollow: true },
        { key: "no value", label: "rows without a value", count: column.n_missing, tone: "coral" as const, hollow: true },
      ]}
    />
  );
}

export function Target() {
  const { datasetId, problems, loadProblems, profile, plan, planBusy, planError, pendingCount, activity, proposePlan } =
    useExperiment();
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  useEffect(loadProblems, [loadProblems]);

  const current = plan.data?.target ?? null;
  const byName = useMemo(
    () => new Map((profile.data?.columns ?? []).map((column) => [column.column, column])),
    [profile.data],
  );
  const needle = query.trim().toLowerCase();
  const candidates = (problems.data?.problems ?? []).filter((one) => one.target.toLowerCase().includes(needle));
  const rejected = (problems.data?.not_predictable ?? []).filter((one) => one.column.toLowerCase().includes(needle));

  const name = chosen ?? current ?? problems.data?.problems[0]?.target ?? null;
  const problem = problems.data?.problems.find((one) => one.target === name) ?? null;
  const rejection = problems.data?.not_predictable.find((one) => one.column === name) ?? null;
  const column = name ? byName.get(name) : undefined;
  const advisor = problems.data?.advisor;
  const busy = planBusy !== null || activity !== "idle";
  const isCurrent = name !== null && name === current;

  const generate = async () => {
    if (!problem) return;
    setConfirming(false);
    if (await proposePlan(problem.title, problem.target)) navigate(sectionHref(datasetId, "preprocessing"));
  };
  const choose = (next: string) => {
    setChosen(next);
    setDetailOpen(true);
  };

  const primary =
    isCurrent && plan.data ? (
      <ButtonLink variant="primary" href={sectionHref(datasetId, "preprocessing")}>
        Continue with plan v{plan.data.version}
      </ButtonLink>
    ) : (
      <Button
        variant="primary"
        disabled={!problem || busy}
        onClick={() => (plan.data ? setConfirming(true) : void generate())}
      >
        {planBusy === "proposing" ? <Spinner /> : null}
        {planBusy === "proposing"
          ? "Generating plan"
          : problem
            ? <>Use <span className="max-w-40 truncate font-mono">{problem.target}</span> as target</>
            : "Select a target"}
      </Button>
    );

  return (
    <Page
      title="Target"
      headline={
        !problems.data ? undefined
        : rejection ? `${rejection.column} cannot be predicted`
        : problem ? (isCurrent ? `Predicting ${problem.target}` : `Predict ${problem.target}?`)
        : name ? `Predicting ${name}` : "Nothing here can be predicted"
      }
      description={
        problem
          ? `${TASKS[problem.kind]}. ${isCurrent ? "This is the column the models learn." : "Choose the column the models should learn, then generate a plan for it."}`
          : "The target is the column the models learn to predict."
      }
      visual={problem && column ? <TargetDots key={problem.target} column={column} problem={problem} /> : undefined}
      actions={
        <>
          {!plan.data && !plan.loading && problems.data ? (
            <Button
              disabled={busy}
              title="ML-BenchX picks the target from measurements, and the advisor may be consulted when it is available"
              onClick={() =>
                void proposePlan("").then((ok) => ok && navigate(sectionHref(datasetId, "preprocessing")))
              }
            >
              Detect automatically
            </Button>
          ) : null}
          {primary}
        </>
      }
    >
      {planError ? <Alert tone="danger" title="The plan was not generated">{planError}</Alert> : null}
      {problems.error ? (
        <Alert tone="danger" title="Target candidates could not be read" action={<Button size="sm" onClick={loadProblems}>Retry</Button>}>
          {problems.error}
        </Alert>
      ) : !problems.data ? (
        <Loading>Assessing which columns can be predicted</Loading>
      ) : (
        <>
          {advisor?.used && advisor.subject ? (
            <Alert tone="neutral" title="Advisor's reading of this dataset">{advisor.subject}</Alert>
          ) : null}
          <MasterDetail
            detailLabel="Target details"
            detailOpen={detailOpen}
            onBack={() => setDetailOpen(false)}
            wide
            master={
              <div className="space-y-6">
                <div>
                  <div className="mb-5 flex flex-wrap items-center gap-3">
                    <SearchInput value={query} onChange={setQuery} label="Search columns" />
                    <span className="tnum ml-auto text-label text-faint" role="status">
                      {plural(candidates.length, "candidate")}
                    </span>
                  </div>
                  <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Target candidates">
                    <table className="table">
                      <thead>
                        <tr>
                          <th scope="col">Column</th>
                          <th scope="col">Task</th>
                          <th scope="col" className="num">Distinct</th>
                          <th scope="col" className="num">Missing</th>
                          <th scope="col" className="max-md:hidden">Assessment</th>
                        </tr>
                      </thead>
                      <tbody>
                        {candidates.map((one) => (
                          <tr
                            key={one.id}
                            data-selectable
                            data-selected={one.target === name}
                            className="cursor-pointer"
                            onClick={() => choose(one.target)}
                          >
                            <td className="max-w-48">
                              <button type="button" aria-pressed={one.target === name} className="block max-w-full truncate text-left font-mono" title={one.target}>
                                {one.target}
                              </button>
                              {one.target === current ? <Badge tone="accent">Current target</Badge> : null}
                            </td>
                            <td className="whitespace-nowrap">{TASKS[one.kind]}</td>
                            <td className="num">{int(one.n_unique)}</td>
                            <td className="num">{one.missing_rate ? pct(one.missing_rate) : "0"}</td>
                            <td className="text-muted max-md:hidden">
                              {one.balance?.imbalanced ? (
                                <span className="font-medium text-warn">Imbalanced {num(one.balance.ratio)}:1. </span>
                              ) : null}
                              {one.caveats.length ? one.caveats[0] : one.reason}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {candidates.length === 0 ? (
                      <p className="px-4 py-8 text-center text-table text-muted">
                        {needle ? "No candidate matches this search." : "No column in this file can be used as a target."}
                      </p>
                    ) : null}
                  </div>
                </div>

                {rejected.length ? (
                  <section>
                    <h2 className="font-display text-[24px] leading-[30px] font-semibold">Not suitable as a target</h2>
                    <div className="mt-2 overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Columns that cannot be predicted">
                      <table className="table">
                        <thead>
                          <tr>
                            <th scope="col">Column</th>
                            <th scope="col">Reason</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rejected.map((one) => (
                            <tr key={one.column} data-selectable data-selected={one.column === name} className="cursor-pointer" onClick={() => choose(one.column)}>
                              <td className="align-top">
                                <button type="button" aria-pressed={one.column === name} className="text-left font-mono">{one.column}</button>
                              </td>
                              <td className="min-w-64 text-muted">{one.reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                ) : null}
              </div>
            }
            detail={
              name ? (
                <>
                  <div className="px-5 pt-6 pb-2 md:px-7">
                    <h2 className="font-mono text-[24px] leading-[30px] font-semibold break-all">{name}</h2>
                    <p className="text-label text-muted">
                      {problem ? TASKS[problem.kind] : rejection ? "Not suitable as a target" : ""}
                      {column ? `, ${kindLabel(column.kind).toLowerCase()} column` : ""}
                    </p>
                  </div>
                  {rejection ? (
                    <div className="p-4 pb-0"><Alert tone="warn">{rejection.reason}</Alert></div>
                  ) : null}
                  {problem ? (
                    <section className="space-y-2.5 px-5 pt-3 md:px-7">
                      <p className="text-table font-medium">{problem.title}</p>
                      <p className="text-table text-muted">{problem.reason}</p>
                      {problem.usefulness ? <p className="text-table text-muted">{problem.usefulness}</p> : null}
                      {problem.provenance === "advisor" ? (
                        <p className="text-label text-faint">Wording by the advisor. Suitability was measured from the file.</p>
                      ) : null}
                      {problem.caveats.map((caveat) => (
                        <Alert key={caveat} tone="warn">{caveat}</Alert>
                      ))}
                    </section>
                  ) : null}
                  <section className="px-5 py-5 md:px-7">
                    <SubHeading aside="Full dataset">Distribution</SubHeading>
                    <Distribution profile={column} />
                  </section>
                  <section className="border-t border-line px-5 py-5 md:px-7">
                    <KeyValues
                      items={[
                        ...(column
                          ? [
                              { label: "Distinct values", value: int(column.n_unique) },
                              {
                                label: "Missing values",
                                value: column.n_missing ? `${int(column.n_missing)} (${pct(column.missing_rate)})` : "0",
                                note: column.n_missing && problem ? "Rows without a target value cannot be used and are removed." : undefined,
                              },
                            ]
                          : []),
                        ...(problem?.balance
                          ? [
                              {
                                label: "Class ratio",
                                value: `${num(problem.balance.ratio)}:1`,
                                note: problem.balance.imbalanced
                                  ? `At or above ${num(problem.balance.threshold)}:1 counts as imbalanced. Read macro F1 before accuracy.`
                                  : "Largest class to smallest. Not flagged as imbalanced.",
                              },
                              { label: "Classes", value: int(problem.balance.n_classes) },
                            ]
                          : []),
                        ...(column?.stats?.mean !== undefined && problem?.kind === "regression"
                          ? [
                              { label: "Mean", value: num(column.stats.mean) },
                              { label: "Median", value: num(column.stats.median) },
                              { label: "Range", value: `${num(column.stats.min)} to ${num(column.stats.max)}` },
                            ]
                          : []),
                      ]}
                    />
                  </section>
                  {problem ? (
                    <p className="border-t border-line px-5 py-5 md:px-7 text-label text-faint">
                      Leakage is checked against this target when the plan is generated. Flagged columns are dropped and
                      can be restored.
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="p-4 text-table text-muted">Select a column to see its distribution and suitability.</p>
              )
            }
          />
          {advisor && !advisor.used && advisor.reason ? (
            <p className="text-label text-faint">{capitalise(advisor.reason)}</p>
          ) : null}
        </>
      )}

      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Generate a plan for a new target?"
        footer={
          <>
            <Button onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void generate()}>Generate plan</Button>
          </>
        }
      >
        <p className="text-body">
          A new plan version will predict <span className="font-mono">{problem?.target}</span> instead of{" "}
          <span className="font-mono">{current}</span>. Existing versions and their runs are kept.
        </p>
        {pendingCount ? (
          <div className="mt-3">
            <Alert tone="warn">{plural(pendingCount, "unsaved change")} to the current plan will be discarded.</Alert>
          </div>
        ) : null}
      </Dialog>
    </Page>
  );
}
