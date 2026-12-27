/**
 * Dataset health under the plan as edited, without storing a version.
 *
 * The server genuinely runs the plan, so the request waits for the edits to settle, an
 * outdated one is aborted, and an answer is remembered: leaving the page and coming back
 * with the same edits asks nothing.
 */

import { useEffect, useState } from "react";
import { api, type PlanAction, type PlanHealthPreview, type PlanOptions } from "../api";

const DEBOUNCE_MS = 450;
const answers = new Map<string, PlanHealthPreview>();

export function usePlanHealth(
  planId: string | null,
  edits: Record<string, PlanAction>,
  options: Partial<PlanOptions>,
): { preview: PlanHealthPreview | null; updating: boolean; error: string | null } {
  const key = planId ? JSON.stringify([planId, edits, options]) : null;
  const [shown, setShown] = useState<{ key: string; planId: string; preview: PlanHealthPreview } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

  useEffect(() => {
    if (!key || !planId) return;
    const known = answers.get(key);
    if (known) {
      setShown({ key, planId, preview: known });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const [, columnEdits, optionEdits] = JSON.parse(key) as [string, typeof edits, typeof options];
      const columns = Object.fromEntries(Object.entries(columnEdits).map(([name, action]) => [name, { action }]));
      api
        .previewPlanHealth(
          planId,
          columns,
          Object.keys(optionEdits).length ? optionEdits : undefined,
          controller.signal,
        )
        .then((preview) => {
          answers.set(key, preview);
          setShown({ key, planId, preview });
        })
        .catch((caught) => {
          if (controller.signal.aborted) return;
          setFailure({ key, message: caught instanceof Error ? caught.message : "Health could not be measured." });
        });
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, planId]);

  const error = failure?.key === key ? failure.message : null;
  return {
    // The last reading stays up while the next is measured, but never one from another plan.
    preview: shown && shown.planId === planId ? shown.preview : null,
    updating: key !== null && shown?.key !== key && !error,
    error,
  };
}
