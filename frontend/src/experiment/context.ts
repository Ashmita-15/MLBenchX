/** The shape of one dataset's experiment, as every section page sees it. */

import { createContext, useContext } from "react";
import type {
  DatasetDetail,
  DatasetProfile,
  Explanation,
  Leaderboard,
  Plan,
  PlanAction,
  PlanOptions,
  ProblemList,
  Recommendation,
  ReuseStatus,
  Run,
  RunProgressEvent,
  TrainingJob,
  TrainProgressEvent,
  Workspace,
} from "../api";

/** A resource fetched once and kept while the dataset is open. */
export type Loadable<T> = { data: T | null; loading: boolean; error: string | null };

export type Experiment = {
  datasetId: string;
  dataset: Loadable<DatasetDetail>;
  profile: Loadable<DatasetProfile>;
  /** Source of the six-dimension health report. Requested by the pages that show it. */
  workspace: Loadable<Workspace>;
  loadWorkspace: () => void;
  /** The questions the file can answer. May consult the advisor, so it is asked once. */
  problems: Loadable<ProblemList>;
  loadProblems: () => void;

  // --- the plan and the edits nobody has saved yet ----------------------------------
  /** `data: null` with no error means no plan has been generated yet. */
  plan: Loadable<Plan>;
  planBusy: "proposing" | "saving" | null;
  planError: string | null;
  edits: Record<string, PlanAction>;
  optionEdits: Partial<PlanOptions>;
  /** How many edits differ from the saved plan. */
  pendingCount: number;
  setAction: (column: string, action: PlanAction) => void;
  setOption: <K extends keyof PlanOptions>(key: K, value: PlanOptions[K]) => void;
  discardEdits: () => void;
  /** Resolves true when a new version was stored. */
  saveEdits: () => Promise<boolean>;
  proposePlan: (goal: string, target?: string) => Promise<boolean>;
  dismissAdvice: () => Promise<void>;

  // --- runs ---------------------------------------------------------------------------
  runs: Run[];
  /** The run every result screen describes. */
  run: Run | null;
  /** True when `run` came from `?run=` rather than from the current plan version. */
  pinned: boolean;
  resultsLoading: boolean;
  activity: "idle" | "running" | "training";
  activityError: string | null;
  job: TrainingJob | null;
  events: RunProgressEvent[];
  trainEvents: TrainProgressEvent[];
  /** The server keeps a run's events for a limited time. `missing` is a finished run
   *  whose stream no longer says anything. */
  timeline: "idle" | "loading" | "ready" | "missing";
  /** Replay a finished run's own event stream into `events` and `trainEvents`. */
  loadTimeline: () => void;
  execute: () => Promise<Run | null>;
  train: (options?: { force?: boolean; runFirst?: boolean }) => Promise<void>;

  board: Leaderboard | null;
  explanation: Explanation | null;
  recommendation: Recommendation | null;
  reuse: ReuseStatus | null;

  // --- selections, held here so they survive moving between sections ------------------
  selectedColumn: string | null;
  selectColumn: (name: string) => void;
  selectedModel: string | null;
  selectModel: (family: string) => void;
};

export const ExperimentContext = createContext<Experiment | null>(null);

export function useExperiment(): Experiment {
  const value = useContext(ExperimentContext);
  if (!value) throw new Error("useExperiment must be used inside an ExperimentProvider");
  return value;
}
