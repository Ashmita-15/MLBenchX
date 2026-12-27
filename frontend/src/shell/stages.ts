/**
 * Where a dataset stands in the workflow, read off its real state.
 *
 * Navigation never blocks: a section whose prerequisite is missing can be opened, and
 * says what it needs. This decides only what the step bar reports.
 */

import type { Experiment } from "../experiment/context";
import type { Section } from "../lib/router";
import type { StatusKind } from "../components/ui";

export type Stage = {
  section: Section;
  label: string;
  /** Null for sections that are reference rather than a step. */
  status: StatusKind | null;
  /** Said to screen readers and in the title, because the icon alone is not a sentence. */
  note: string;
};

export function stages(e: Experiment): Stage[] {
  const plan = e.plan.data;
  const ran = e.run?.status === "succeeded";
  const runFailed = e.run?.status === "failed";
  const trainFailed = ran && !e.board && e.job?.status === "failed";
  const needsPlan = "Select a target variable first";
  const needsRun = "Run the plan first";
  const needsModels = "Train models first";

  return [
    {
      section: "overview",
      label: "Overview",
      status: e.profile.data ? "done" : e.profile.error ? "failed" : "queued",
      note: e.profile.data ? "Profiled" : (e.profile.error ?? "Reading the profile"),
    },
    {
      section: "target",
      label: "Target",
      status: plan ? "done" : "idle",
      note: plan ? `Target: ${plan.target}` : "No target selected",
    },
    {
      section: "preprocessing",
      label: "Preprocessing",
      status: e.pendingCount ? "warning" : plan ? "done" : "idle",
      note: e.pendingCount
        ? `${e.pendingCount} unsaved ${e.pendingCount === 1 ? "change" : "changes"}`
        : plan
          ? `Plan v${plan.version}`
          : needsPlan,
    },
    {
      section: "pipeline",
      label: "Pipeline",
      status: null,
      note: "Step-level pipeline and editable Python",
    },
    {
      section: "execution",
      label: "Execution",
      status:
        e.activity !== "idle"
          ? "running"
          : runFailed || trainFailed
            ? "failed"
            : ran
              ? "done"
              : "idle",
      note:
        e.activity === "running"
          ? "Preprocessing is running"
          : e.activity === "training"
            ? "Models are training"
            : runFailed
              ? "The last run failed"
              : trainFailed
                ? "Training failed"
                : ran
                  ? "Completed"
                  : plan
                    ? "Not run yet"
                    : needsPlan,
    },
    {
      section: "evaluation",
      label: "Evaluation",
      status: e.board ? "done" : "idle",
      note: e.board ? "Results available" : ran ? needsModels : needsRun,
    },
    {
      section: "explainability",
      label: "Explainability",
      status: e.explanation?.status === "succeeded" ? "done" : "idle",
      note: e.explanation?.status === "succeeded" ? "Explanation available" : needsModels,
    },
    {
      section: "artifacts",
      label: "Artifacts",
      status: null,
      note: ran ? `${e.run?.artifacts.length ?? 0} files` : needsRun,
    },
    {
      section: "history",
      label: "History",
      status: null,
      note: `${e.runs.length} ${e.runs.length === 1 ? "run" : "runs"}`,
    },
  ];
}
