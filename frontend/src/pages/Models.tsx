/** Every model this account has saved. */

import { useCallback, useEffect, useState } from "react";
import { api, type SavedModel } from "../api";
import { ModelsTable } from "../components/ModelsTable";
import { Alert, Button, ButtonLink, Skeleton } from "../components/ui";
import { plural } from "../lib/format";
import { Field, FieldHeader } from "../shell/AppShell";

export function Models() {
  const [models, setModels] = useState<SavedModel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    api
      .listModels()
      .then(setModels)
      .catch((caught) => setError(caught instanceof Error ? caught.message : "The models could not be listed."));
  }, []);
  useEffect(load, [load]);
  const none = models?.length === 0;

  return (
    <div className={`min-h-screen ${none ? "bg-field" : ""}`}>
      <FieldHeader here="models" />
      <Field
        title="Your models"
        headline={none ? "No models yet" : "Put a model to work"}
        description={
          none
            ? "Train on a dataset and the winning model is saved here, ready to predict new rows or to download."
            : "Open one to predict new rows, or download it and run it on your own computer. Each carries the preprocessing it was trained with."
        }
        actions={none ? <ButtonLink variant="primary" href="#/datasets">Open your datasets</ButtonLink> : undefined}
        fill={none}
      />
      {none ? null : (
        <main className="mx-auto max-w-[1520px] px-5 py-10 md:px-12 md:py-14">
          {error ? (
            <Alert tone="danger" title="Models could not be listed" action={<Button size="sm" onClick={load}>Retry</Button>}>{error}</Alert>
          ) : models === null ? (
            <Skeleton className="h-64" />
          ) : (
            <section aria-label="Saved models">
              <h2 className="mb-5 font-display text-page font-semibold">{plural(models.length, "saved model")}</h2>
              <ModelsTable models={models} onDeleted={(id) => setModels((all) => (all ?? []).filter((one) => one.id !== id))} />
            </section>
          )}
        </main>
      )}
    </div>
  );
}
