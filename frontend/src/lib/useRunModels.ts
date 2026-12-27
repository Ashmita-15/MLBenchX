import { useCallback, useEffect, useState } from "react";
import { api, type SavedModel } from "../api";

/** The models saved for one run. Null until they are known. */
export function useRunModels(runId: string | undefined, stamp?: string | null) {
  const [models, setModels] = useState<SavedModel[] | null>(null);
  const load = useCallback(() => {
    if (!runId) return;
    api.listModels(runId).then(setModels).catch(() => setModels(null));
  }, [runId]);
  // `stamp` changes when the run is trained again, which replaces its model.
  useEffect(load, [load, stamp]);
  return { models, reload: load };
}
