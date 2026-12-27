/** What the reader should know about the rows they sent. */

import type { PredictionNote } from "../../api";
import { Alert } from "../../components/ui";
import { plural } from "../../lib/format";

/** Filling a blank is routine. Guessing about something never seen is not. */
const ROUTINE = new Set(["blank", "filled", "extra_columns"]);

export function Notes({ notes, single = false }: { notes: PredictionNote[]; single?: boolean }) {
  const serious = notes.some((one) => !ROUTINE.has(one.kind));
  return (
    <Alert tone={serious ? "warn" : "info"} title={single ? "About these values" : `${plural(notes.length, "thing")} to know about these rows`}>
      <ul className="space-y-1">
        {notes.map((one, index) => <li key={index}>{one.message}</li>)}
      </ul>
    </Alert>
  );
}
