/** A file of new rows, answered in one go. */

import { Download, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { api, type FilePrediction, type SavedModelDetail } from "../../api";
import { RankedBars } from "../../components/bars";
import { Alert, Button, MetricStrip, Section, Spinner, SubHeading } from "../../components/ui";
import { int, num, pct, plural } from "../../lib/format";
import { Notes } from "./Notes";

const cell = (value: string | number | boolean | null) => (value === null || value === "" ? "–" : typeof value === "number" ? num(value) : String(value));

export function ManyRows({ model }: { model: SavedModelDetail }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<FilePrediction | null>(null);
  const [busy, setBusy] = useState<"reading" | "saving" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  async function predict(chosen: File) {
    setFile(chosen);
    setResult(null);
    setError(null);
    setBusy("reading");
    try {
      setResult(await api.predictFile(model.id, chosen));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The file could not be read.");
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!file) return;
    setBusy("saving");
    setError(null);
    try {
      const url = URL.createObjectURL(await api.predictFileCsv(model.id, file));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${file.name.replace(/\.[^.]+$/, "")}_predictions.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The predictions could not be saved.");
    } finally {
      setBusy(null);
    }
  }

  const counts = result?.summary.counts;
  return (
    <Section
      title="Predict a file"
      note={
        <>
          Columns are matched by name, in any order. The file is read, answered and forgotten.{" "}
          <a className="font-medium text-accent underline underline-offset-2" href={api.modelSampleUrl(model.id)} download>Download a sample file</a> with the right columns.
        </>
      }
    >
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const dropped = event.dataTransfer.files[0];
          if (dropped && !busy) void predict(dropped);
        }}
        className={`flex flex-wrap items-center gap-x-5 gap-y-3 rounded-panel border-2 border-dashed px-6 py-7 ${dragging ? "border-accent bg-accent-surface" : "border-line-strong"}`}
      >
        <p className="min-w-0 flex-1 basis-60 text-body" role="status">
          {busy === "reading" ? (
            <span className="flex items-center gap-2"><Spinner /> Predicting {file?.name}</span>
          ) : result && file ? (
            <span className="[overflow-wrap:anywhere]"><span className="font-medium">{file.name}</span>, {plural(result.rows, "row")} predicted</span>
          ) : (
            "Drop a CSV, Excel, JSON or Parquet file here"
          )}
        </p>
        <input
          ref={input}
          type="file"
          accept=".csv,.tsv,.txt,.xlsx,.xls,.xlsm,.json,.jsonl,.ndjson,.parquet,.pq"
          className="sr-only"
          tabIndex={-1}
          aria-label="File of new rows"
          onChange={(event) => {
            const chosen = event.target.files?.[0];
            event.target.value = "";
            if (chosen) void predict(chosen);
          }}
        />
        <Button variant={result ? "secondary" : "primary"} disabled={busy !== null} onClick={() => input.current?.click()}>
          <Upload size={14} aria-hidden /> {result ? "Choose another file" : "Choose file"}
        </Button>
        {result ? (
          <Button variant="primary" disabled={busy !== null} onClick={() => void save()}>
            {busy === "saving" ? <Spinner /> : <Download size={14} aria-hidden />} Download predictions
          </Button>
        ) : null}
      </div>
      {error ? <div className="mt-4"><Alert tone="danger" title="No predictions">{error}</Alert></div> : null}
      {result ? (
        <div className="mt-8 space-y-8">
          {counts ? (
            <div className="max-w-2xl">
              <SubHeading>How the predictions fall</SubHeading>
              <RankedBars
                label="Rows predicted as each class"
                mono={false}
                items={counts.slice(0, 12).map((one) => ({ key: one.label, label: one.label, value: one.rows, display: `${int(one.rows)} (${pct(one.rows / result.rows, 0)})` }))}
              />
              {counts.length > 12 ? <p className="mt-2 text-label text-faint">The 12 commonest of {counts.length} classes.</p> : null}
            </div>
          ) : (
            <MetricStrip
              items={[
                { label: "Lowest prediction", value: num(result.summary.lowest) },
                { label: "Middle prediction", value: num(result.summary.middle), note: "Half are above it" },
                { label: "Highest prediction", value: num(result.summary.highest) },
              ]}
            />
          )}
          {result.notes.length ? <Notes notes={result.notes} /> : null}
          <div>
            <SubHeading aside={result.rows > result.preview.length ? `First ${result.preview.length} of ${int(result.rows)} rows` : undefined}>Predictions</SubHeading>
            <div className="max-h-[440px] overflow-auto" data-scroll tabIndex={0} role="region" aria-label="Predicted rows">
              <table className="table table-sticky">
                <thead>
                  <tr>{result.columns.map((name, index) => <th key={`${index}-${name}`} scope="col" className="font-mono text-[14px]">{name}</th>)}</tr>
                </thead>
                <tbody>
                  {result.preview.map((row, at) => (
                    <tr key={at}>
                      {row.map((value, index) => (
                        <td key={index} className={`tnum max-w-64 truncate ${index === 0 ? "font-semibold" : index < result.added.length ? "" : "text-muted"}`}>{cell(value)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}
    </Section>
  );
}
