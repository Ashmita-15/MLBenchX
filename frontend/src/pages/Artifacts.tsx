/** The files a run left behind, by what they are for. Only files that exist are listed. */

import { Download } from "lucide-react";
import { useEffect } from "react";
import { api } from "../api";
import { DotField } from "../components/DotField";
import { RunNotice } from "../components/RunNotice";
import { useResultsState } from "../components/useResultsState";
import { ButtonLink, Disclosure, KeyValues, Select, Status } from "../components/ui";
import { useExperiment } from "../experiment/context";
import { bytes, dateTime, duration, int, pct, plural } from "../lib/format";
import { modelHref, navigate, sectionHref } from "../lib/router";
import { useRunModels } from "../lib/useRunModels";
import { Page } from "../shell/AppShell";

type Entry = { artifact: string; file: string; type: string; detail: string };

const CATEGORIES: { title: string; entries: Entry[] }[] = [
  {
    title: "Processed datasets",
    entries: [
      { artifact: "train", file: "train.parquet", type: "Parquet", detail: "Transformed training rows with the target" },
      { artifact: "test", file: "test.parquet", type: "Parquet", detail: "Transformed held-out rows with the target" },
    ],
  },
  {
    title: "Preprocessing pipelines",
    entries: [{ artifact: "pipeline", file: "pipeline.joblib", type: "scikit-learn pipeline", detail: "Fitted transformers. Load only from a source you trust." }],
  },
  {
    title: "Scripts",
    entries: [{ artifact: "script", file: "pipeline.py", type: "Python", detail: "Standalone script that reproduces the preprocessing" }],
  },
  {
    title: "Schemas and plans",
    entries: [
      { artifact: "schema", file: "schema.json", type: "JSON", detail: "Input columns, output features and their sources" },
      { artifact: "plan", file: "plan.json", type: "JSON", detail: "Every transformation, its rationale and its options" },
    ],
  },
  {
    title: "Reports",
    entries: [
      { artifact: "models", file: "models.json", type: "JSON", detail: "Leaderboard, metrics, fold scores and diagnosis" },
      { artifact: "explain", file: "explanation.json", type: "JSON", detail: "Feature importance for the selected model" },
    ],
  },
  { title: "Logs", entries: [{ artifact: "log", file: "log.json", type: "JSON", detail: "Every recorded preprocessing step" }] },
];

export function Artifacts() {
  const { run, runs, plan, events, timeline, loadTimeline, datasetId, pinned, job } = useExperiment();
  const { models } = useRunModels(run?.id, job?.completed_at);
  const state = useResultsState({ section: "artifacts", needs: "plan", ready: run?.status === "succeeded" });
  // The run's own event stream records how large each file was when it was written.
  useEffect(loadTimeline, [loadTimeline]);
  const sizes = new Map(
    events
      .filter((event) => event.phase === "assemble" && typeof event.evidence.bytes === "number")
      .map((event) => [String(event.evidence.artifact), Number(event.evidence.bytes)]),
  );
  const finished = runs.filter((one) => one.status === "succeeded" && one.artifacts.length > 0);
  const known = new Set(CATEGORIES.flatMap((group) => group.entries.map((entry) => entry.artifact)));

  return (
    <Page
      title="Artifacts"
      headline={run?.status === "succeeded" ? `${plural(run.artifacts.length, "file")} to take with you` : undefined}
      description={
        run?.status === "succeeded"
          ? `Written by the run of plan v${run.plan_version}: the prepared data, the fitted pipeline, the script that reproduces it and every report.`
          : "Files written by one run."
      }
      visual={
        run?.status === "succeeded" ? (
          <DotField
            unit="row"
            groups={[
              { key: "train", label: "rows in train.parquet", count: run.split.train_rows, tone: "gold" },
              { key: "test", label: "rows in test.parquet", count: run.split.test_rows, tone: "white", hollow: true },
            ]}
          />
        ) : undefined
      }
      actions={
        run?.status === "succeeded" ? (
          <>
            {finished.length > 1 ? (
              <Select
                label="Run"
                className="max-w-72"
                value={run.id}
                onChange={(id) => navigate(sectionHref(datasetId, "artifacts", id))}
                options={(finished.some((one) => one.id === run.id) ? finished : [run, ...finished]).map((one) => ({ value: one.id, label: `Plan v${one.plan_version}, ${dateTime(one.created_at)}` }))}
              />
            ) : null}
            <ButtonLink variant="primary" href={api.bundleUrl(run.id)} download>
              <Download size={14} aria-hidden /> Download all
            </ButtonLink>
          </>
        ) : undefined
      }
      {...state}
    >
      <RunNotice section="artifacts" />
      {((current) => {
        if (current?.status !== "succeeded") return null;
          const groups = CATEGORIES.map((group) => ({ ...group, entries: group.entries.filter((entry) => current.artifacts.includes(entry.artifact)) }))
            .concat({
              title: "Other files",
              entries: current.artifacts.filter((name) => !known.has(name)).map((name) => ({ artifact: name, file: name, type: "File", detail: "" })),
            })
            .filter((group) => group.entries.length > 0);
          return (
            <>
              <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Artifacts">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">File</th>
                      <th scope="col" className="max-md:hidden">Contents</th>
                      <th scope="col" className="max-sm:hidden">Type</th>
                      <th scope="col" className="num">Size</th>
                      <th scope="col" className="max-lg:hidden">Plan</th>
                      <th scope="col" className="max-lg:hidden">Written</th>
                      <th scope="col"><span className="sr-only">Download</span></th>
                    </tr>
                  </thead>
                  {models?.length ? (
                    <tbody>
                      <tr><th scope="colgroup" colSpan={7} className="!border-b !border-line pt-8 font-display text-section">Trained models</th></tr>
                      {models.map((one) => (
                        <tr key={one.id}>
                          <td><a className="font-medium whitespace-nowrap text-accent hover:underline" href={modelHref(one.id)}>{one.kind === "tuned" ? `Tuned ${one.label}` : one.label}</a></td>
                          <td className="text-muted max-md:hidden">The model with its preprocessing and a script that predicts new rows</td>
                          <td className="text-muted max-sm:hidden">ZIP</td>
                          <td className="num">{bytes(one.size_bytes)}</td>
                          <td className="max-lg:hidden">v{current.plan_version}</td>
                          <td className="whitespace-nowrap text-muted max-lg:hidden">{dateTime(one.created_at)}</td>
                          <td className="text-right">
                            <ButtonLink size="sm" href={api.modelDownloadUrl(one.id)} download aria-label={`Download ${one.label}`}>
                              <Download size={13} aria-hidden /> <span className="max-sm:sr-only">Download</span>
                            </ButtonLink>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  ) : null}
                  {groups.map((group) => (
                    <tbody key={group.title}>
                      <tr><th scope="colgroup" colSpan={7} className="!border-b !border-line pt-8 font-display text-section">{group.title}</th></tr>
                      {group.entries.map((entry) => {
                        const trained = entry.artifact === "models" || entry.artifact === "explain";
                        const size = sizes.get(entry.artifact);
                        return (
                          <tr key={entry.artifact}>
                            <td className="font-mono whitespace-nowrap">{entry.file}</td>
                            <td className="text-muted max-md:hidden">{entry.detail}</td>
                            <td className="text-muted max-sm:hidden">{entry.type}</td>
                            <td className="num">{size !== undefined ? bytes(size) : <span className="text-faint">{timeline === "loading" || timeline === "idle" ? "…" : "Not recorded"}</span>}</td>
                            <td className="max-lg:hidden">v{current.plan_version}</td>
                            <td className="whitespace-nowrap text-muted max-lg:hidden">{dateTime(trained ? (job?.completed_at ?? null) : current.completed_at)}</td>
                            <td className="text-right">
                              <ButtonLink size="sm" href={api.artifactUrl(current.id, entry.artifact)} download aria-label={`Download ${entry.file}`}>
                                <Download size={13} aria-hidden /> <span className="max-sm:sr-only">Download</span>
                              </ButtonLink>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  ))}
                </table>
              </div>
              <p className="text-label text-faint">
                {plural(current.artifacts.length, "file")} from the run of plan v{current.plan_version}
                {plan.data && !pinned && plan.data.version !== current.plan_version ? ` (the current plan is v${plan.data.version})` : ""}.
                {timeline === "missing" ? " File sizes come from the run's event record, which is no longer stored." : ""}{" "}
                The bundle holds the files above with a README and the run record. Models are downloaded on their own.
              </p>
              <Disclosure summary="Reproducibility metadata">
                <KeyValues
                  columns={2}
                  items={[
                    { label: "Run ID", value: <span className="font-mono text-label break-all">{current.id}</span> },
                    { label: "Plan ID", value: <span className="font-mono text-label break-all">{current.plan_id}</span> },
                    {
                      label: "Output hash",
                      value: <span className="font-mono text-label break-all">{current.output_hash ?? "–"}</span>,
                      note: "The same plan version on the same file produces the same hash.",
                    },
                    { label: "Seed", value: current.split.seed },
                    {
                      label: "Split",
                      value: `${int(current.split.train_rows)} / ${int(current.split.test_rows)}`,
                      note: `${pct(current.split.test_size)} held out, ${current.split.stratified ? "stratified by class" : "not stratified"}`,
                    },
                    { label: "Duration", value: duration(current.duration_ms) },
                    { label: "Status", value: <Status kind="done">Completed</Status> },
                    { label: "Finished", value: dateTime(current.completed_at) },
                  ]}
                />
              </Disclosure>
            </>
          );
      })(run)}
    </Page>
  );
}
