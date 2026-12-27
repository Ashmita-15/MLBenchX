/**
 * What the advisory layer proposed, and what became of each proposal.
 *
 * Rejections are listed as plainly as adoptions: they are the evidence that proposals
 * are checked against measurements before anything uses them.
 */

import type { AdvisorBlock, AdvisorDecision } from "../api";
import { capitalise, plural } from "../lib/format";
import { Alert, Button, Status, type StatusKind } from "./ui";

const OUTCOMES: Record<AdvisorDecision["outcome"], { kind: StatusKind; label: string }> = {
  adopted: { kind: "done", label: "Used" },
  agreed: { kind: "idle", label: "Agreed" },
  rejected: { kind: "warning", label: "Not used" },
  unavailable: { kind: "idle", label: "None" },
};

function fieldLabel(field: string): string {
  if (field.startsWith("column:")) {
    const [, name, part] = field.split(":");
    return part === "role" ? `${name} (flagged)` : name;
  }
  const names: Record<string, string> = {
    target: "Target variable",
    task: "Task",
    health_narrative: "Health summary",
    warnings: "Warnings",
  };
  return names[field] ?? field;
}

export function AdvisorSummary({
  advisor,
  onDismiss,
  busy,
}: {
  advisor: AdvisorBlock | null;
  /** Return to the target measured from the file. */
  onDismiss: () => void;
  busy: boolean;
}) {
  if (!advisor?.used) {
    return (
      <Alert tone="neutral" title="All decisions were measured from the data">
        {advisor?.reason ? capitalise(advisor.reason) : "The advisor contributed nothing to this plan."}
      </Alert>
    );
  }
  const { decisions, target } = advisor;
  const used = decisions.filter((one) => one.outcome === "adopted").length;
  const refused = decisions.filter((one) => one.outcome === "rejected").length;

  return (
    <div className="space-y-4">
      <p className="max-w-[90ch] text-body text-muted">
        The advisor ({advisor.model || "language model"}) made {plural(decisions.length, "suggestion")}: {used} changed
        the plan and {refused} failed a check against the data. It receives column statistics, not rows.
        {advisor.cached ? " This answer was reused from an earlier identical request." : ""}
      </p>
      {target && target.adopted !== target.deterministic ? (
        <Alert
          tone="warn"
          title={<>The advisor changed the target to <span className="font-mono">{target.adopted}</span></>}
          action={
            <Button size="sm" disabled={busy} onClick={onDismiss}>
              Use {target.deterministic} instead
            </Button>
          }
        >
          Measurements alone would have selected <span className="font-mono">{target.deterministic}</span>.
        </Alert>
      ) : null}
      {advisor.narrative ? (
        <Alert tone="neutral" title="Advisor's summary">{advisor.narrative}</Alert>
      ) : null}
      {advisor.warnings.map((warning) => (
        <Alert key={warning} tone="neutral" title="Advisor's note, not a measurement">{warning}</Alert>
      ))}
      <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Advisor suggestions">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Subject</th>
              <th scope="col">Outcome</th>
              <th scope="col">Advisor's reasoning</th>
              <th scope="col">Result of the check</th>
            </tr>
          </thead>
          <tbody>
            {decisions.map((one, index) => (
              <tr key={`${one.field}-${index}`}>
                <td className="font-mono">{fieldLabel(one.field)}</td>
                <td><Status kind={OUTCOMES[one.outcome].kind}>{OUTCOMES[one.outcome].label}</Status></td>
                <td className="min-w-52 text-muted">{one.advisor_reason || "–"}</td>
                <td className="min-w-52 text-muted">{one.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
