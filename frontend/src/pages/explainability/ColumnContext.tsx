/** The end of a column's inspector: what it holds, and what preparation did to it. */

import type { Run } from "../../api";
import { Distribution } from "../../components/charts";
import { ButtonLink, SubHeading } from "../../components/ui";
import { useExperiment } from "../../experiment/context";
import { actionLabel } from "../../lib/format";
import { sectionHref } from "../../lib/router";
import { technical } from "../../lib/wording";

export const INSPECTOR_PART = "border-t border-line px-5 py-5 md:px-7";

export function ColumnContext({ column, run }: { column: string | null; run: Run }) {
  const { profile, plan, datasetId, selectColumn, pinned } = useExperiment();
  const columnProfile = profile.data?.columns.find((one) => one.column === column);
  // The plan on screen describes this run only when the versions agree.
  const columnPlan = plan.data?.version === run.plan_version ? plan.data.columns.find((one) => one.column === column) : undefined;
  return (
    <>
      {columnProfile ? (
        <section className={INSPECTOR_PART}>
          <SubHeading aside="Full dataset">Distribution of <span className="font-mono">{column}</span></SubHeading>
          <Distribution profile={columnProfile} />
        </section>
      ) : null}
      {columnPlan ? (
        <section className={INSPECTOR_PART}>
          <SubHeading>Transformation</SubHeading>
          <p className="text-table">{actionLabel(columnPlan.action)}</p>
          <p className="mt-1 text-table text-muted">{technical(columnPlan.reason)}</p>
          {pinned ? null : (
            <ButtonLink size="sm" className="mt-2" href={sectionHref(datasetId, "preprocessing")} onClick={() => selectColumn(columnPlan.column)}>
              Open in preprocessing
            </ButtonLink>
          )}
        </section>
      ) : null}
    </>
  );
}
