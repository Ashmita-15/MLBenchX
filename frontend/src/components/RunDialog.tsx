/** Confirming a run of the current plan, and choosing whether to train as well. */

import { useState } from "react";
import { useExperiment } from "../experiment/context";
import { plural } from "../lib/format";
import { navigate, sectionHref } from "../lib/router";
import { Alert, Button, Dialog } from "./ui";

export function RunPlanButton({ variant = "primary" }: { variant?: "primary" | "secondary" }) {
  const { plan, pendingCount, activity, planBusy, datasetId, execute, train, saveEdits } = useExperiment();
  const [open, setOpen] = useState(false);
  const current = plan.data;
  if (!current) return null;

  const start = (withTraining: boolean) => {
    setOpen(false);
    // Unpinned: the execution page has to follow the run that is about to start.
    navigate(sectionHref(datasetId, "execution"));
    void (withTraining ? train({ runFirst: true }) : execute());
  };

  return (
    <>
      <Button variant={variant} disabled={activity !== "idle" || planBusy !== null} onClick={() => setOpen(true)}>
        {activity === "idle" ? `Run plan v${current.version}` : "Running"}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`Run plan v${current.version}`}
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => start(false)}>Preprocess only</Button>
            <Button variant="primary" onClick={() => start(true)}>Preprocess and train</Button>
          </>
        }
      >
        <p className="text-body">
          The plan runs on the full dataset. Rows are split first, transformations are fitted on the training rows, and
          the result is applied to the held-out rows. Training then fits six model families.
        </p>
        {pendingCount ? (
          <div className="mt-3">
            <Alert
              tone="warn"
              title={`${plural(pendingCount, "unsaved change")} will not be included`}
              action={
                <Button size="sm" disabled={planBusy !== null} onClick={() => void saveEdits()}>
                  Save as new version
                </Button>
              }
            >
              This runs the saved plan v{current.version}.
            </Alert>
          </div>
        ) : null}
      </Dialog>
    </>
  );
}
