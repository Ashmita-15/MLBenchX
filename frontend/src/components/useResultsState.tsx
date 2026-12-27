/** The state of a results page that has no results, asked the same way by each of them. */

import type { ReactNode } from "react";
import { useExperiment } from "../experiment/context";
import { sectionHref, type Section } from "../lib/router";
import { RunPlanButton } from "./RunDialog";
import { OtherResults } from "./RunNotice";
import { Button, ButtonLink } from "./ui";

/** What a page shows instead of its evidence. Spread onto `Page`. */
export type PageState = { headline: string; description?: ReactNode; actions?: ReactNode; visual?: undefined; fill: true };

/**
 * The state of a results page that has nothing to show yet, or null when it does.
 *
 * It is the page's headline rather than a box below one, so what is missing and the
 * button that fixes it are the first things on the screen.
 */
export function useResultsState({
  section,
  needs,
  ready,
}: {
  section: Section;
  /** The artifact this page is drawn from. */
  needs: string;
  ready: boolean;
}): PageState | null {
  const { plan, run, resultsLoading, activity, datasetId, train, activityError } = useExperiment();
  if (ready && run) return null;
  if (activity !== "idle") {
    return {
      fill: true,
      headline: activity === "running" ? "Preprocessing is running" : "Models are training",
      description: "Results appear here when the job finishes.",
      actions: <ButtonLink variant="primary" href={sectionHref(datasetId, "execution")}>Open execution</ButtonLink>,
    };
  }
  if (plan.loading || resultsLoading) return { fill: true, headline: "Reading results" };
  if (!plan.data && !run) {
    return {
      fill: true,
      headline: "No experiment yet",
      description: "Select a target variable, review the preprocessing plan, then run it.",
      actions: <ButtonLink variant="primary" href={sectionHref(datasetId, "target")}>Select target variable</ButtonLink>,
    };
  }
  if (run?.status === "succeeded") {
    return {
      fill: true,
      headline: activityError ? "Training did not finish" : "No models trained yet",
      description: activityError ?? `The data from plan v${run.plan_version} is prepared. Training fits six model families on it.`,
      actions: (
        <>
          <Button variant="primary" onClick={() => void train()}>Train models</Button>
          <OtherResults section={section} needs={needs} />
        </>
      ),
    };
  }
  const failed = run?.status === "failed";
  return {
    fill: true,
    headline: failed ? "The last run of this plan failed" : plan.data ? `Plan v${plan.data.version} has no completed run` : "This run has no results",
    description: failed ? (run.error?.message ?? "The run failed without reporting a reason.") : "Results are shown for one plan version at a time.",
    actions: (
      <>
        <RunPlanButton />
        <OtherResults section={section} needs={needs} />
      </>
    ),
  };
}
