/**
 * One real held-out row, explained. This is what the page opens on: a person who has
 * never met SHAP can follow one row before meeting any average.
 */

import { Check, X } from "lucide-react";
import { useState } from "react";
import type { ExplainedRow, Explanation, ShapDetail } from "../../api";
import { Disclosure, Section, Tabs } from "../../components/ui";
import { exampleName, exampleRule, rowValue, shown, unitOf, type Unit } from "../../explain/shap";
import { num, plural } from "../../lib/format";
import { Waterfall } from "./Waterfall";

function Story({ example, detail, target, unit }: { example: ExplainedRow; detail: ShapDetail; target: string; unit: Unit }) {
  const { output, background } = detail;
  const regression = example.explained === null;
  const top = example.columns[0];
  const answer = regression ? unit.level(example.output) : `${target} = ${shown(example.predicted)}`;
  const raises = top.push >= 0;
  return (
    <p className="max-w-[60ch] text-[20px] leading-[1.55] text-white max-sm:text-[18px]">
      The model predicts <strong>{answer}</strong>
      {example.row === null ? " for this row" : ` for row ${example.row}`}
      {regression ? `. The actual value was ${shown(example.actual)}.` : example.correct ? ", and that is what happened." : `, but it was ${shown(example.actual)}.`}{" "}
      It starts at {unit.level(example.base)}, the average {unit.noun}
      {output.threshold === 0 || regression ? "" : ` of ${target} = ${shown(example.explained)}`} over {plural(background.rows, "training row")}.{" "}
      <strong>
        <span className="font-mono text-[0.95em]">{top.column}</span> ({rowValue(top)})
      </strong>{" "}
      {raises ? "raises" : "lowers"} it by {unit.size(Math.abs(top.push))}, the largest push.{" "}
      {regression
        ? null
        : output.threshold !== null
          ? `The final ${unit.noun} is ${unit.level(example.output)}, and anything above ${output.threshold === 0 ? "0" : unit.level(output.threshold)} is predicted as ${shown(example.explained)}.`
          : `The final ${unit.noun} of ${shown(example.explained)} is ${unit.level(example.output)}.`}
    </p>
  );
}

function Outcome({ example, unit }: { example: ExplainedRow; unit: Unit }) {
  const regression = example.explained === null;
  const box = "min-w-0 border-t-[3px] pt-3";
  const figure = "mt-1 font-display text-[30px] leading-9 font-semibold text-white [overflow-wrap:anywhere]";
  return (
    <dl className="grid grid-cols-2 gap-x-6 self-start">
      <div className={`${box} border-white/50`}>
        <dt className="text-table text-field-soft">What the model said</dt>
        <dd className={figure}>{regression ? unit.level(example.output) : shown(example.predicted)}</dd>
      </div>
      <div className={`${box} ${example.correct === false ? "border-coral" : "border-gold"}`}>
        <dt className="text-table text-field-soft">What actually happened</dt>
        <dd className={figure}>{shown(example.actual)}</dd>
        <dd className="mt-1 flex items-center gap-1.5 text-table text-white">
          {regression ? (
            `Off by ${num(Math.abs(example.output - Number(example.actual)))}`
          ) : example.correct ? (
            <><Check size={16} aria-hidden /> The model was right</>
          ) : (
            <><X size={16} aria-hidden /> The model was wrong</>
          )}
        </dd>
      </div>
    </dl>
  );
}

function Numbers({ example, unit }: { example: ExplainedRow; unit: Unit }) {
  const estimated = example.columns.some((piece) => piece.error !== undefined);
  let total = example.base;
  return (
    <div className="mt-3 overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Every column's push for this row">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Column</th>
            <th scope="col">This row</th>
            <th scope="col" className="num">Push</th>
            {estimated ? <th scope="col" className="num">Standard error</th> : null}
            <th scope="col" className="num">Total so far</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td colSpan={estimated ? 4 : 3}>Starting point</td>
            <td className="num">{unit.level(example.base)}</td>
          </tr>
          {example.columns.map((piece) => {
            total += piece.push;
            return (
              <tr key={piece.column}>
                <td className="font-mono">{piece.column}</td>
                <td>{rowValue(piece)}</td>
                <td className="num">{unit.push(piece.push)}</td>
                {estimated ? <td className="num">{piece.error === undefined ? "–" : `± ${unit.size(piece.error)}`}</td> : null}
                <td className="num">{unit.level(total)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ExampleSection({ explanation, target }: { explanation: Explanation & ShapDetail; target: string }) {
  const [chosen, setChosen] = useState("0");
  const example = explanation.examples[Number(chosen)] ?? explanation.examples[0];
  if (!example) return null;
  const unit = unitOf(explanation.output.kind, Math.max(...example.columns.map((piece) => Math.abs(piece.push))));
  const toward = example.explained === null ? "prediction" : `${unit.noun} of ${shown(example.explained)}`;
  return (
    <Section
      title="One prediction, explained"
      note="Real rows the model never saw in training. Pick one to see how it reached its answer."
    >
      <Tabs
        label="Example rows"
        value={chosen}
        onChange={setChosen}
        options={explanation.examples.map((one, index) => ({ value: String(index), label: exampleName(one) }))}
      />
      <div className="on-field mt-5 rounded-panel bg-field p-5 sm:p-8 lg:p-10" key={chosen}>
        <div className="grid gap-x-14 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,24rem)]">
          <Story example={example} detail={explanation} target={target} unit={unit} />
          <Outcome example={example} unit={unit} />
        </div>
        <div className="mt-10">
          <Waterfall example={example} unit={unit} output={explanation.output} background={explanation.background.rows} />
        </div>
        <ul className="mt-5 flex flex-wrap gap-x-6 gap-y-1.5 text-table text-field-soft">
          <li className="flex items-center gap-2"><span aria-hidden className="h-3 w-5 rounded-[3px] bg-gold" />Raises the {toward}</li>
          <li className="flex items-center gap-2"><span aria-hidden className="h-3 w-5 rounded-[3px] bg-coral" />Lowers it</li>
          {explanation.output.threshold === null ? null : (
            <li className="flex items-center gap-2">
              <span aria-hidden className="h-4 border-l border-dashed border-white" />
              Above {explanation.output.threshold === 0 ? "0" : unit.level(explanation.output.threshold)}, the answer is {shown(example.explained)}
            </li>
          )}
        </ul>
        <div className="mt-7 space-y-3 border-t border-white/30 pt-5">
          <Disclosure summary="How to read this">
            <p className="max-w-[72ch] text-table text-white">
              The starting point is the model's average {unit.noun} over {plural(explanation.background.rows, "training row")}. Each bar is how far that
              average moves once this row's value is known, averaged over {explanation.exact ? "every order" : "a sample of the orders"} the columns could be
              revealed in. The bars add up to the model's answer
              {explanation.output.kind === "score" ? ", which is a score and not a probability" : ""}
              {explanation.output.kind === "probability" ? ", and “pts” means percentage points" : ""}.
            </p>
          </Disclosure>
          <Disclosure summary="Every column as a table"><Numbers example={example} unit={unit} /></Disclosure>
          <p className="text-label text-field-soft">
            Chosen by a fixed rule: {exampleRule(example)}.
            {explanation.original_values ? "" : " The original row could not be matched with certainty, so prepared values are shown."}
          </p>
        </div>
      </div>
    </Section>
  );
}
