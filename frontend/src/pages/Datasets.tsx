/** Upload, and every dataset already stored. */

import { Trash2, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, type DatasetSummary, type Usage } from "../api";
import { DeleteDataset } from "../components/DeleteDataset";
import {
  Alert,
  Button,
  ButtonLink,
  EmptyState,
  IconButton,
  SearchInput,
  Select,
  Skeleton,
  SortHeader,
  Spinner,
} from "../components/ui";
import { bytes, dateTime, fileFormat, int, parseTime, plural } from "../lib/format";
import { navigate, sectionHref } from "../lib/router";
import { Field, FieldHeader } from "../shell/AppShell";

const EXTENSIONS = [".csv", ".tsv", ".txt", ".xlsx", ".xls", ".xlsm", ".json", ".jsonl", ".ndjson", ".parquet", ".pq"];
/** The server's default limit, until it has said what its own is. Checking here only saves
 *  sending a file that is certain to be refused. */
const MAX_BYTES = 25 * 1024 * 1024;

/** A limit, which is always a round number: "25 MB", "1 GB". */
const size = (value: number) => bytes(value).replace(".0 ", " ");

type SortKey = "filename" | "n_rows" | "n_columns" | "size_bytes" | "health_score" | "created_at";
type UploadState =
  | { phase: "idle" }
  | { phase: "sending"; name: string; fraction: number }
  | { phase: "reading"; name: string }
  | { phase: "duplicate"; dataset: DatasetSummary; matches: DatasetSummary[] };

function UploadPanel({
  datasets,
  limit,
  onUploaded,
}: {
  datasets: DatasetSummary[];
  limit: number;
  onUploaded: (dataset: DatasetSummary) => void;
}) {
  const [state, setState] = useState<UploadState>({ phase: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const busy = state.phase === "sending" || state.phase === "reading";
  // Either copy can be deleted from the list below while the notice is showing.
  const listed = (one: DatasetSummary) => datasets.some((other) => other.id === one.id);
  const duplicate =
    state.phase === "duplicate" && listed(state.dataset) && state.matches.some(listed)
      ? { dataset: state.dataset, match: state.matches.filter(listed)[0] }
      : null;

  const submit = useCallback(
    async (file: File) => {
      setError(null);
      const extension = `.${file.name.split(".").pop()?.toLowerCase()}`;
      if (!file.name.includes(".") || !EXTENSIONS.includes(extension)) {
        setError(`${file.name} is not a supported format. Use ${EXTENSIONS.join(", ")}.`);
        return;
      }
      if (file.size > limit) {
        setError(`${file.name} is ${bytes(file.size)}. The limit is ${size(limit)}.`);
        return;
      }
      setState({ phase: "sending", name: file.name, fraction: 0 });
      try {
        const dataset = await api.uploadDataset(file, (fraction) =>
          setState(
            fraction < 1 ? { phase: "sending", name: file.name, fraction } : { phase: "reading", name: file.name },
          ),
        );
        // The list carries no content hash, so this can say "looks the same", never "is".
        const matches = datasets.filter(
          (one) =>
            one.id !== dataset.id &&
            one.size_bytes === dataset.size_bytes &&
            one.n_rows === dataset.n_rows &&
            one.n_columns === dataset.n_columns,
        );
        onUploaded(dataset);
        if (matches.length) setState({ phase: "duplicate", dataset, matches });
        else navigate(sectionHref(dataset.id, "overview"));
      } catch (caught) {
        setState({ phase: "idle" });
        setError(caught instanceof ApiError ? caught.message : "The file could not be read.");
      }
    },
    [datasets, limit, onUploaded],
  );

  return (
    <div className="space-y-3">
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files[0];
          if (file && !busy) void submit(file);
        }}
        className={`flex flex-wrap items-center gap-x-5 gap-y-3 rounded-panel border-2 border-dashed px-6 py-8 md:px-9 md:py-11 ${
          dragging ? "border-gold bg-white/15" : "border-white/55"
        }`}
      >
        <div className="min-w-0 flex-1 basis-64" role="status">
          {busy ? (
            <>
              <p className="flex items-center gap-2 text-body font-medium text-text">
                <Spinner />
                <span className="truncate">
                  {state.phase === "sending"
                    ? `Uploading ${state.name}, ${Math.round(state.fraction * 100)}%`
                    : `Reading and profiling ${state.name}`}
                </span>
              </p>
              {state.phase === "sending" ? (
                <div className="mt-2 h-1.5 overflow-hidden rounded-[3px] bg-subtle">
                  <div className="h-full bg-accent" style={{ width: `${state.fraction * 100}%` }} />
                </div>
              ) : (
                <div className="indeterminate mt-2 h-1.5 rounded-[3px] bg-subtle" />
              )}
            </>
          ) : (
            <>
              <p className="font-display text-page font-semibold text-text">Drop a file here</p>
              <p className="mt-1.5 text-body text-muted">
                CSV, TSV, text, Excel, JSON, JSON Lines or Parquet, up to {size(limit)}. The first row should hold column names.
              </p>
            </>
          )}
        </div>
        <input
          ref={input}
          type="file"
          accept={EXTENSIONS.join(",")}
          className="sr-only"
          tabIndex={-1}
          aria-label="Dataset file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void submit(file);
          }}
        />
        <Button variant="primary" disabled={busy} onClick={() => input.current?.click()}>
          <Upload size={14} aria-hidden /> Choose file
        </Button>
      </div>

      {/* Notices sit on white so their own colours stay readable. */}
      <div className="off-field space-y-3 empty:hidden">
        {error ? (
          <Alert tone="danger" title="Upload failed">
            {error}
          </Alert>
        ) : null}
        {duplicate ? (
          <Alert
            tone="warn"
            title={`${duplicate.dataset.filename} was uploaded, and may duplicate an existing dataset`}
            action={
              <div className="flex flex-wrap gap-2">
                <ButtonLink size="sm" href={sectionHref(duplicate.match.id, "overview")}>
                  Open existing
                </ButtonLink>
                <ButtonLink size="sm" variant="primary" href={sectionHref(duplicate.dataset.id, "overview")}>
                  Continue with new upload
                </ButtonLink>
              </div>
            }
          >
            {duplicate.match.filename}, uploaded {dateTime(duplicate.match.created_at)}, has the same size, row
            count and column count. Identical data with the same target and task can reuse its trained models.
          </Alert>
        ) : null}
      </div>
    </div>
  );
}

export function Datasets() {
  const [datasets, setDatasets] = useState<DatasetSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [format, setFormat] = useState("all");
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: "created_at", descending: true });
  const [deleting, setDeleting] = useState<DatasetSummary | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  // Asked again whenever a dataset comes or goes. The page works without the answer.
  const count = datasets?.length;
  useEffect(() => {
    let current = true;
    api.usage().then((now) => current && setUsage(now)).catch(() => undefined);
    return () => {
      current = false;
    };
  }, [count]);

  const load = useCallback(() => {
    setError(null);
    api
      .listDatasets()
      .then(setDatasets)
      .catch((caught) => setError(caught instanceof Error ? caught.message : "The datasets could not be listed."));
  }, []);
  useEffect(load, [load]);

  const formats = useMemo(
    () => [...new Set((datasets ?? []).map((one) => fileFormat(one.filename)))].sort(),
    [datasets],
  );
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (datasets ?? [])
      .filter((one) => one.filename.toLowerCase().includes(needle))
      .filter((one) => format === "all" || fileFormat(one.filename) === format)
      .sort((a, b) => {
        const left = a[sort.key];
        const right = b[sort.key];
        const order =
          typeof left === "number" && typeof right === "number"
            ? left - right
            : sort.key === "created_at"
              ? parseTime(a.created_at).getTime() - parseTime(b.created_at).getTime()
              : String(left).localeCompare(String(right));
        return sort.descending ? -order : order;
      });
  }, [datasets, format, query, sort]);

  const heading = (key: SortKey, label: string) => (
    <SortHeader
      active={sort.key === key}
      descending={sort.descending}
      onClick={() =>
        setSort((current) => ({
          key,
          descending: current.key === key ? !current.descending : key !== "filename",
        }))
      }
    >
      {label}
    </SortHeader>
  );
  const ariaSort = (key: SortKey) => (sort.key === key ? (sort.descending ? "descending" : "ascending") : "none");

  return (
    <div className="min-h-screen">
      <FieldHeader here="datasets" />
      <Field
        title="Your datasets"
        headline="Start with a table"
        description="Upload a file and it is profiled at once. Nothing is trained until you choose a column to predict."
        visual={
          <UploadPanel
            datasets={datasets ?? []}
            limit={usage?.upload_bytes_allowed ?? MAX_BYTES}
            onUploaded={(dataset) => setDatasets((current) => [dataset, ...(current ?? [])])}
          />
        }
      />

      <main className="mx-auto max-w-[1520px] space-y-6 px-5 py-10 md:px-12 md:py-14">
        {error ? (
          <Alert tone="danger" title="Datasets could not be listed" action={<Button size="sm" onClick={load}>Retry</Button>}>
            {error}
          </Alert>
        ) : datasets === null ? (
          <Skeleton className="h-64" />
        ) : datasets.length === 0 ? (
          <div className="panel">
            <EmptyState title="No datasets yet">
              Upload a tabular file to profile its columns, choose a target variable and build a preprocessing plan.
            </EmptyState>
          </div>
        ) : (
          <section aria-label="Uploaded datasets">
            <div className="mb-5 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
              <h2 className="font-display text-page font-semibold">{plural(datasets.length, "dataset")} so far</h2>
              {usage ? (
                <p className="tnum text-table text-muted">
                  Using {bytes(usage.bytes_used)} of {size(usage.bytes_allowed)}, models included
                </p>
              ) : null}
            </div>
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <SearchInput value={query} onChange={setQuery} label="Search by filename" className="w-64 max-w-full" />
              {formats.length > 1 ? (
                <Select
                  value={format}
                  onChange={setFormat}
                  label="Filter by format"
                  options={[{ value: "all", label: "All formats" }, ...formats.map((one) => ({ value: one, label: one }))]}
                />
              ) : null}
              <span className="tnum ml-auto text-label text-faint" role="status">
                {shown.length} of {datasets.length}
              </span>
            </div>
            <div className="overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Dataset table">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col" aria-sort={ariaSort("filename")}>{heading("filename", "Filename")}</th>
                    <th scope="col" className="max-md:hidden">Format</th>
                    <th scope="col" className="num" aria-sort={ariaSort("n_rows")}>{heading("n_rows", "Rows")}</th>
                    <th scope="col" className="num" aria-sort={ariaSort("n_columns")}>{heading("n_columns", "Columns")}</th>
                    <th scope="col" className="num max-md:hidden" aria-sort={ariaSort("size_bytes")}>{heading("size_bytes", "Size")}</th>
                    <th
                      scope="col"
                      className="num max-sm:hidden"
                      aria-sort={ariaSort("health_score")}
                      title="Measured while the file is read. The six-dimension health score is on each dataset's overview."
                    >
                      {heading("health_score", "Ingest quality")}
                    </th>
                    <th scope="col" className="max-sm:hidden" aria-sort={ariaSort("created_at")}>{heading("created_at", "Uploaded")}</th>
                    <th scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((one) => (
                    <tr
                      key={one.id}
                      data-selectable
                      className="cursor-pointer"
                      onClick={(event) => {
                        // The filename is a real link; this widens its target to the row.
                        if (!(event.target as HTMLElement).closest("a,button")) navigate(sectionHref(one.id, "overview"));
                      }}
                    >
                      <td className="max-w-72">
                        <a href={sectionHref(one.id, "overview")} className="block truncate font-mono text-text hover:text-accent" title={one.filename}>
                          {one.filename}
                        </a>
                        <span className="text-label text-faint sm:hidden">{dateTime(one.created_at)}</span>
                      </td>
                      <td className="text-muted max-md:hidden">{fileFormat(one.filename)}</td>
                      <td className="num">{int(one.n_rows)}</td>
                      <td className="num">{int(one.n_columns)}</td>
                      <td className="num text-muted max-md:hidden">{bytes(one.size_bytes)}</td>
                      <td className="num max-sm:hidden">{one.health_score}<span className="text-faint"> / 100</span></td>
                      <td className="whitespace-nowrap text-muted max-sm:hidden">{dateTime(one.created_at)}</td>
                      <td className="w-10 text-right">
                        <IconButton label={`Delete ${one.filename}`} onClick={() => setDeleting(one)}>
                          <Trash2 size={14} aria-hidden />
                        </IconButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {shown.length === 0 ? (
                <p className="px-4 py-8 text-center text-table text-muted">No dataset matches this search.</p>
              ) : null}
            </div>
          </section>
        )}
      </main>

      <DeleteDataset
        dataset={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={() => {
          setDatasets((current) => (current ?? []).filter((one) => one.id !== deleting?.id));
          setDeleting(null);
        }}
      />
    </div>
  );
}
