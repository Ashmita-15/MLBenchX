/** Confirming a deletion that cannot be undone. The upload time tells copies of one file apart. */

import { useState } from "react";
import { api } from "../api";
import { dateTime } from "../lib/format";
import { Alert, Button, Dialog, Spinner } from "./ui";

export function DeleteDataset({
  dataset,
  onClose,
  onDeleted,
}: {
  /** Null keeps the dialog closed. */
  dataset: { id: string; filename: string; created_at?: string } | null;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    if (deleting) return;
    setError(null);
    onClose();
  };

  return (
    <Dialog
      open={dataset !== null}
      title="Delete this dataset?"
      onClose={close}
      footer={
        <>
          <Button disabled={deleting} onClick={close}>
            Keep it
          </Button>
          <Button
            variant="danger"
            disabled={deleting}
            onClick={async () => {
              if (!dataset) return;
              setDeleting(true);
              setError(null);
              try {
                await api.deleteDataset(dataset.id);
                onDeleted();
              } catch (caught) {
                setError(caught instanceof Error ? caught.message : "The dataset could not be deleted.");
              } finally {
                setDeleting(false);
              }
            }}
          >
            {deleting ? <Spinner /> : null} Delete permanently
          </Button>
        </>
      }
    >
      <p className="text-body text-text">
        This removes <span className="font-mono">{dataset?.filename}</span>
        {dataset?.created_at ? `, uploaded ${dateTime(dataset.created_at)},` : ""} and everything made from it: the
        profile, the pipeline and its history, every plan, run and saved model, and the stored copy of the file.
      </p>
      <p className="mt-2 text-table text-muted">It cannot be undone. Other datasets are not affected.</p>
      {error ? (
        <div className="mt-3">
          <Alert tone="danger">{error}</Alert>
        </div>
      ) : null}
    </Dialog>
  );
}
