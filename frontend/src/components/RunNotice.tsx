/** Which run a results page is showing, so an old run is never read as the current plan's,
 *  and the way to another one. */

import { useExperiment } from "../experiment/context";
import { dateTime } from "../lib/format";
import { sectionHref, type Section } from "../lib/router";
import { Alert, ButtonLink } from "./ui";

export function RunNotice({ section }: { section: Section }) {
  const { run, plan, pinned, datasetId } = useExperiment();
  if (!pinned || !run) return null;
  return (
    <Alert
      tone="info"
      title={`Showing the run of plan v${run.plan_version} from ${dateTime(run.created_at)}`}
      action={<ButtonLink size="sm" href={sectionHref(datasetId, section)}>Show current plan</ButtonLink>}
    >
      {plan.data && plan.data.version !== run.plan_version
        ? `The current plan is v${plan.data.version}, so these results do not reflect it.`
        : null}
    </Alert>
  );
}

/** The way to results that do exist: the current plan from an old run, or the newest
 *  earlier run from a plan version that has none of its own. */
export function OtherResults({ section, needs }: { section: Section; needs: string }) {
  const { runs, datasetId, run, pinned } = useExperiment();
  if (pinned) return <ButtonLink href={sectionHref(datasetId, section)}>Show current plan</ButtonLink>;
  const earlier = runs.find((one) => one.id !== run?.id && one.artifacts.includes(needs));
  if (!earlier) return null;
  return (
    <ButtonLink href={sectionHref(datasetId, section, earlier.id)}>
      Open results from plan v{earlier.plan_version}
    </ButtonLink>
  );
}
