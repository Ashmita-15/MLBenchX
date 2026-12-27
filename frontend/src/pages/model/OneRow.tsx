/** One new row, typed in, and what the model says about it. */

import { useId, useState } from "react";
import { api, type ModelInput, type RowPrediction, type SavedModelDetail } from "../../api";
import { RankedBars } from "../../components/bars";
import { Alert, Button, SearchInput, Section, Spinner } from "../../components/ui";
import { num, pct } from "../../lib/format";
import { Notes } from "./Notes";

/** Past this many columns the form is easier to search than to read. */
const LONG_FORM = 16;
const CONTROL = "h-11 w-full rounded-control border border-line-strong bg-surface px-3 text-table text-text hover:border-faint";

const typicalOf = (input: ModelInput): string => {
  const { typical, kind, whole } = input;
  if (typical === null || typical === undefined) return "";
  if (kind === "datetime") return String(typical).slice(0, String(typical).includes("T00:00:00") ? 10 : 16);
  if (typeof typical === "number") return String(whole ? Math.round(typical) : typical);
  return String(typical);
};

function Input({ input, value, onChange }: { input: ModelInput; value: string; onChange: (next: string) => void }) {
  const id = useId();
  const range = input.kind === "numeric" && input.min != null && input.max != null ? `${num(input.min)} to ${num(input.max)} in training` : null;
  const shared = { id, "aria-describedby": range ? `${id}-range` : undefined, className: CONTROL };
  const options = input.categories ?? [];
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block truncate font-mono text-[14px] font-medium" title={input.name}>{input.name}</label>
      {input.kind === "boolean" ? (
        <select {...shared} value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="">Blank</option>
          <option value="True">Yes</option>
          <option value="False">No</option>
        </select>
      ) : options.length && options.length <= 40 ? (
        <select {...shared} value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="">Blank</option>
          {options.map((one) => <option key={one} value={one}>{one}</option>)}
        </select>
      ) : (
        <>
          <input
            {...shared}
            value={value}
            type={input.kind === "datetime" ? (typicalOf(input).length > 10 ? "datetime-local" : "date") : "text"}
            inputMode={input.kind === "numeric" ? "decimal" : undefined}
            autoComplete="off"
            list={options.length ? `${id}-options` : undefined}
            onChange={(event) => onChange(event.target.value)}
          />
          {options.length ? <datalist id={`${id}-options`}>{options.map((one) => <option key={one} value={one} />)}</datalist> : null}
        </>
      )}
      {range ? <p id={`${id}-range`} className="tnum mt-1 text-label text-faint">{range}</p> : null}
    </div>
  );
}

function Answer({ result, model, stale }: { result: RowPrediction; model: SavedModelDetail; stale: boolean }) {
  const answer = typeof result.prediction === "number" ? num(result.prediction) : String(result.prediction ?? "–");
  return (
    <div className={stale ? "opacity-55" : ""}>
      <p className="text-table text-muted">Predicted <span className="font-mono text-text">{model.target}</span></p>
      <p className="mt-1 font-display text-[clamp(40px,5vw,64px)] leading-none font-semibold tracking-[-0.03em] [overflow-wrap:anywhere] text-accent">{answer}</p>
      {result.probabilities.length ? (
        <div className="mt-6">
          <RankedBars
            label="How the model splits its belief"
            mono={false}
            max={1}
            items={result.probabilities.slice(0, 8).map((one) => ({ key: one.label, label: one.label, value: one.probability, display: pct(one.probability, 0) }))}
          />
          <p className="mt-2 text-label text-faint">
            {result.probabilities.length > 8 ? `The eight likeliest of ${result.probabilities.length}. ` : ""}
            The model's own estimates. They are not calibrated, so read them as more or less sure, not as exact odds.
          </p>
        </div>
      ) : null}
      {result.notes.length ? <div className="mt-6"><Notes notes={result.notes} single /></div> : null}
    </div>
  );
}

export function OneRow({ model }: { model: SavedModelDetail }) {
  const ordinary = () => Object.fromEntries(model.columns.map((one) => [one.name, typicalOf(one)]));
  const [values, setValues] = useState<Record<string, string>>(ordinary);
  const [result, setResult] = useState<{ answer: RowPrediction; from: Record<string, string> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const filled = model.columns.some((one) => typicalOf(one) !== "");
  const long = model.columns.length > LONG_FORM;
  const shown = model.columns.filter((one) => one.name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <Section
      title="Predict one row"
      note={
        filled
          ? "Filled in with an ordinary row: the middle or commonest value of each column. Change what you know, and choose blank for what you don't."
          : "Fill in what you know and leave the rest blank."
      }
    >
      <div className="grid items-start gap-x-14 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)]">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setBusy(true);
            setError(null);
            const from = values;
            api
              .predictRow(model.id, from)
              .then((answer) => setResult({ answer, from }))
              .catch((caught) => setError(caught instanceof Error ? caught.message : "The prediction failed."))
              .finally(() => setBusy(false));
          }}
        >
          {long ? <SearchInput value={query} onChange={setQuery} label="Find a column" className="mb-5 w-72 max-w-full" /> : null}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,200px),1fr))] gap-x-5 gap-y-5">
            {shown.map((one) => (
              <Input key={one.name} input={one} value={values[one.name] ?? ""} onChange={(next) => setValues((all) => ({ ...all, [one.name]: next }))} />
            ))}
          </div>
          {shown.length === 0 ? <p className="text-table text-muted">No column matches this search.</p> : null}
          <div className="mt-7 flex flex-wrap gap-2.5">
            <Button variant="primary" type="submit" disabled={busy}>{busy ? <Spinner /> : null} Predict</Button>
            {filled ? <Button onClick={() => setValues(ordinary())}>Reset to an ordinary row</Button> : null}
          </div>
        </form>
        <div className="panel p-5 md:p-7 lg:sticky lg:top-6" aria-live="polite">
          {error ? (
            <Alert tone="danger" title="No prediction">{error}</Alert>
          ) : result ? (
            <>
              <Answer result={result.answer} model={model} stale={result.from !== values} />
              {result.from !== values ? <p className="mt-4 text-table font-medium">The values have changed. Predict again to update this.</p> : null}
            </>
          ) : (
            <p className="text-body text-muted">The answer appears here.</p>
          )}
        </div>
      </div>
    </Section>
  );
}
