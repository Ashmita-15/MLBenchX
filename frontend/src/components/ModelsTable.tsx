/** Saved models in a table: what each predicts, how well, and what can be done with it. */

import { Download, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, type SavedModel } from "../api";
import { bytes, dateTime, metricLabel, score } from "../lib/format";
import { modelHref, navigate } from "../lib/router";
import { Alert, Badge, Button, ButtonLink, Dialog, IconButton, Spinner } from "./ui";

export function ModelsTable({ models, onDeleted }: { models: SavedModel[]; onDeleted: (id: string) => void }) {
  const [deleting, setDeleting] = useState<SavedModel | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    if (busy) return;
    setDeleting(null);
    setError(null);
  };
  return (
    <>
      <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Saved models">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Predicts</th>
              <th scope="col">Model</th>
              <th scope="col" className="max-md:hidden">Trained on</th>
              <th scope="col" className="num">Held-out score</th>
              <th scope="col" className="num max-lg:hidden">Size</th>
              <th scope="col" className="max-lg:hidden">Saved</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {models.map((one) => (
              <tr
                key={one.id}
                data-selectable
                className="cursor-pointer"
                onClick={(event) => {
                  if (!(event.target as HTMLElement).closest("a,button")) navigate(modelHref(one.id));
                }}
              >
                <td className="max-w-56">
                  <a href={modelHref(one.id)} title={one.target} className="block truncate font-mono text-text hover:text-accent">{one.target}</a>
                </td>
                <td>
                  <span className="mr-2">{one.label}</span>
                  {one.kind === "tuned" ? <Badge tone="info">Tuned</Badge> : null}
                </td>
                <td className="max-w-64 truncate font-mono text-muted max-md:hidden" title={one.dataset}>{one.dataset}</td>
                <td className="num">
                  {score(one.score, 3)} <span className="text-faint">{metricLabel(one.primary_metric)}</span>
                </td>
                <td className="num text-muted max-lg:hidden">{bytes(one.size_bytes)}</td>
                <td className="whitespace-nowrap text-muted max-lg:hidden">{dateTime(one.created_at)}</td>
                <td>
                  <span className="flex items-center justify-end gap-1">
                    <ButtonLink size="sm" href={api.modelDownloadUrl(one.id)} download aria-label={`Download the model predicting ${one.target}`}>
                      <Download size={13} aria-hidden /> <span className="max-sm:sr-only">Download</span>
                    </ButtonLink>
                    <IconButton label={`Delete the ${one.label} predicting ${one.target}`} onClick={() => setDeleting(one)}>
                      <Trash2 size={14} aria-hidden />
                    </IconButton>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Dialog
        open={deleting !== null}
        onClose={close}
        title="Delete this model?"
        footer={
          <>
            <Button disabled={busy} onClick={close}>Keep it</Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={async () => {
                if (!deleting) return;
                setBusy(true);
                setError(null);
                try {
                  await api.deleteModel(deleting.id);
                  onDeleted(deleting.id);
                  setDeleting(null);
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : "The model could not be deleted.");
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? <Spinner /> : null} Delete model
            </Button>
          </>
        }
      >
        <p className="text-body text-text">
          The {deleting?.label} predicting <span className="font-mono">{deleting?.target}</span> will be removed. Its dataset and
          results stay, and training again makes a new one. Copies you have downloaded keep working.
        </p>
        {error ? <div className="mt-3"><Alert tone="danger">{error}</Alert></div> : null}
      </Dialog>
    </>
  );
}
