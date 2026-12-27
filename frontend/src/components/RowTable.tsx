/** Pages of actual rows, searched and sorted by the server. Missing and outlying cells
 *  are marked, and each mark has a word as well as a colour. */

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type PreviewPage, type Workspace } from "../api";
import { int, kindLabel } from "../lib/format";
import { Alert, IconButton, SearchInput, Segmented, Skeleton, SortHeader } from "./ui";

export function RowTable({ workspace, originalOnly = false }: { workspace: Workspace; originalOnly?: boolean }) {
  const compiled = !originalOnly && workspace.latest_compilation?.status === "success";
  const compilationId = workspace.latest_compilation?.id;
  const [which, setWhich] = useState<"original" | "processed">("original");
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("");
  const [descending, setDescending] = useState(false);
  const [data, setData] = useState<PreviewPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const view = compiled ? which : "original";

  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () => {
        api
          .preview(workspace.id, { which: view, page, pageSize: 25, search, sort, descending })
          .then((next) => {
            if (!current) return;
            setData(next);
            setError(null);
          })
          .catch((caught) => {
            if (current) setError(caught instanceof Error ? caught.message : "The rows could not be read.");
          });
      },
      search ? 300 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // A new compilation means new processed rows, so its id is part of the question.
  }, [workspace.id, view, page, search, sort, descending, compilationId]);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        {compiled ? (
          <Segmented
            label="Rows to show"
            value={view}
            onChange={(next) => {
              setWhich(next);
              setPage(1);
            }}
            options={[
              { value: "original", label: "Original" },
              { value: "processed", label: "Processed" },
            ]}
          />
        ) : null}
        <SearchInput
          value={search}
          onChange={(next) => {
            setSearch(next);
            setPage(1);
          }}
          label="Search rows"
          className="w-48"
        />
        {data ? (
          <span className="tnum text-label text-faint">
            {int(data.total_rows)} rows, {data.columns.length} columns
          </span>
        ) : null}
        <span className="flex items-center gap-3 text-label text-faint max-md:hidden">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[2px] border border-warn-border bg-warn-surface" /> Missing
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[2px] border border-danger-border bg-danger-surface" /> Outlier
          </span>
        </span>
        <div className="ml-auto flex items-center gap-1">
          <IconButton label="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            <ChevronLeft size={15} aria-hidden />
          </IconButton>
          <span className="tnum text-label text-muted">
            {page} / {data?.total_pages ?? 1}
          </span>
          <IconButton label="Next page" disabled={!data || page >= data.total_pages} onClick={() => setPage(page + 1)}>
            <ChevronRight size={15} aria-hidden />
          </IconButton>
        </div>
      </div>
      {error ? (
        <div className="p-3">
          <Alert tone="danger" title="Rows could not be loaded">{error}</Alert>
        </div>
      ) : !data ? (
        <div className="p-3">
          <Skeleton className="h-40" />
        </div>
      ) : data.rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-table text-muted">
          {search ? `No row contains “${search}”.` : "There are no rows to show."}
        </p>
      ) : (
        <div className="max-h-[36rem] overflow-auto" data-scroll tabIndex={0} role="region" aria-label="Dataset rows">
          <table className="table table-sticky">
            <thead>
              <tr>
                <th scope="col" className="num">Row</th>
                {data.columns.map((column) => (
                  <th key={column.name} scope="col" aria-sort={sort === column.name ? (descending ? "descending" : "ascending") : "none"}>
                    <SortHeader
                      active={sort === column.name}
                      descending={descending}
                      onClick={() => {
                        setDescending(sort === column.name ? !descending : false);
                        setSort(column.name);
                      }}
                    >
                      <span className="max-w-44 truncate font-mono text-text">{column.name}</span>
                    </SortHeader>
                    <span className="block font-normal text-faint">
                      {kindLabel(column.kind)}
                      {column.missing ? `, ${int(column.missing)} missing` : ""}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.index}>
                  <td className="num text-faint">{row.index + 1}</td>
                  {data.columns.map((column) => {
                    const cell = row.cells[column.name];
                    const text = String(cell?.value ?? "");
                    return (
                      <td
                        key={column.name}
                        title={cell?.missing ? "Missing value" : cell?.outlier ? `${text}: outside the interquartile-range bounds` : text}
                        className={`max-w-52 truncate font-mono ${
                          cell?.missing ? "bg-warn-surface text-warn" : cell?.outlier ? "bg-danger-surface text-danger" : ""
                        }`}
                      >
                        {cell?.missing ? "missing" : text}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
