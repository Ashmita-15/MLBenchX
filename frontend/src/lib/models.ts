import type { Leaderboard, ModelRow } from "../api";
import type { StatusKind } from "../components/ui";

/**
 * The server's verdicts under hedged names. It compares two scores with thresholds,
 * which can raise a suspicion but cannot establish that a model generalises.
 */
export const DIAGNOSES: Record<NonNullable<ModelRow["diagnosis"]>["verdict"], { label: string; kind: StatusKind }> = {
  good_generalization: { label: "No warning signs", kind: "done" },
  overfitting: { label: "Possible overfitting", kind: "warning" },
  underfitting: { label: "Possible underfitting", kind: "warning" },
  unstable: { label: "Unstable across folds", kind: "warning" },
  insufficient_evidence: { label: "Insufficient evidence", kind: "idle" },
};

/** The recommended model, or the best held-out score where nothing was recommended. */
export const bestOf = (board: Leaderboard | null | undefined): ModelRow | undefined =>
  board?.models.find((row) => row.family === (board.selection?.recommended ?? board.best_family));
