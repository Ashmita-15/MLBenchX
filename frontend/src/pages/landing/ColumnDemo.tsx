/** Six real columns of the recorded run. Choosing one shows the decision and its effect in place. */

import { useRef, useState } from "react";
import { flushSync } from "react-dom";

type Column = {
  name: string;
  decision: string;
  measured: string;
  reason: string;
  /** The columns the model receives instead, with their values before scaling. */
  output: { name: string; cells: string[] }[];
};

const ROW_NUMBERS = [1, 2, 6, 7, 62];
const RAW: Record<string, (string | null)[]> = {
  Sex: ["male", "female", "male", "male", "female"],
  Age: ["22", "38", null, "54", "38"],
  Ticket: ["A/5 21171", "PC 17599", "330877", "17463", "113572"],
  Fare: ["7.25", "71.28", "8.46", "51.86", "80.00"],
  Cabin: [null, "C85", null, "E46", "B28"],
  Embarked: ["S", "C", "Q", "S", null],
};

const COLUMNS: Column[] = [
  {
    name: "Sex",
    decision: "Encode as 0 or 1",
    measured: "2 distinct values, none missing.",
    reason: "Two values fit in a single column.",
    output: [{ name: "Sex", cells: ["1", "0", "1", "1", "0"] }],
  },
  {
    name: "Age",
    decision: "Fill with the median, 28.5",
    measured: "137 of 712 training rows have no age (19%).",
    reason: "A few extreme ages cannot pull the median. A second column records which rows were blank, because being missing may itself be a signal.",
    output: [
      { name: "Age", cells: ["22", "38", "28.5", "54", "38"] },
      { name: "Age_was_missing", cells: ["0", "0", "1", "0", "0"] },
    ],
  },
  {
    name: "Ticket",
    decision: "Drop the column",
    measured: "571 different values across 712 training rows.",
    reason: "It identifies the row and does not describe it.",
    output: [],
  },
  {
    name: "Fare",
    decision: "Keep, and flag the skew",
    measured: "None missing. Skewness +4.65.",
    reason: "No gaps to fill. Most fares sit on one side of a long tail, so the plan offers a transform and leaves the choice to you.",
    output: [{ name: "Fare", cells: ["7.25", "71.28", "8.46", "51.86", "80.00"] }],
  },
  {
    name: "Cabin",
    decision: "Drop the column",
    measured: "78% of the training rows have no value.",
    reason: "Filling that much would record the fill value more than your data.",
    output: [],
  },
  {
    name: "Embarked",
    decision: "One column per value",
    measured: "3 distinct values, 2 training rows missing.",
    reason: "One column each avoids implying the ports have an order. Blanks take the most common port, S.",
    output: [
      { name: "Embarked_C", cells: ["0", "1", "0", "0", "0"] },
      { name: "Embarked_Q", cells: ["0", "0", "1", "0", "0"] },
      { name: "Embarked_S", cells: ["1", "0", "0", "1", "1"] },
    ],
  },
];

export function ColumnDemo() {
  const [chosen, setChosen] = useState("Age");
  const region = useRef<HTMLDivElement>(null);
  const column = COLUMNS.find((one) => one.name === chosen) ?? COLUMNS[0];
  const dropped = column.output.length === 0;

  /** On a narrow screen the result opens to the right, so bring the chosen column to the left edge. */
  const choose = (name: string, heading: HTMLElement | null) => {
    flushSync(() => setChosen(name));
    if (!heading) return;
    const left = heading.offsetLeft - 8;
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    region.current?.scrollTo({ left, behavior: smooth ? "smooth" : "auto" });
  };

  return (
    <div>
      <div ref={region} className="relative overflow-x-auto" data-scroll tabIndex={0} role="region" aria-label="Five rows of the Titanic file">
        <table className="tnum w-full border-separate border-spacing-0 text-left text-[15px] leading-6 md:text-[17px]">
          <thead>
            <tr>
              <th scope="col" className="w-14 border-b-2 border-text pr-3 pb-2 align-bottom text-body font-normal text-muted">Row</th>
              {COLUMNS.map(({ name, output }) => {
                const active = name === chosen;
                return [
                  <th key={name} scope="col" className="border-b-2 border-text pr-2 pb-2 pl-3 align-bottom">
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={(event) => choose(name, event.currentTarget.closest("th"))}
                      className={`-ml-2 rounded-[6px] px-2 py-1.5 font-mono text-[14px] font-medium md:text-[16px] ${
                        active ? "bg-field text-white" : "text-field underline decoration-field/40 decoration-2 underline-offset-4 hover:bg-field-wash"
                      }`}
                    >
                      {name}
                    </button>
                  </th>,
                  ...(active
                    ? output.map((made, index) => (
                        <th
                          key={`${name}-${made.name}`}
                          scope="col"
                          className={`border-b-2 border-field bg-field-wash px-3 pt-3 pb-2 align-bottom font-mono text-table font-medium whitespace-nowrap text-field ${index === 0 ? "rounded-tl-[6px]" : ""} ${index === output.length - 1 ? "rounded-tr-[6px]" : ""}`}
                        >
                          <span className="block font-sans font-normal text-muted">{index === 0 ? "Becomes" : "and"}</span>
                          {made.name}
                        </th>
                      ))
                    : []),
                ];
              })}
            </tr>
          </thead>
          <tbody>
            {ROW_NUMBERS.map((number, at) => (
              <tr key={number}>
                <th scope="row" className="border-b border-line py-3 pr-3 text-body font-normal text-muted">{number}</th>
                {COLUMNS.map(({ name, output }) => {
                  const active = name === chosen;
                  const raw = RAW[name][at];
                  return [
                    <td key={name} className={`border-b border-line py-3 pr-4 pl-3 whitespace-nowrap ${active && dropped ? "text-muted line-through decoration-danger decoration-2" : ""}`}>
                      {raw ?? <span className="text-muted">missing</span>}
                    </td>,
                    ...(active
                      ? output.map((made) => (
                          <td key={`${name}-${made.name}`} className={`border-b border-white bg-field-wash px-3 py-3 ${raw === null && made.cells[at] !== "0" ? "font-semibold text-field" : ""}`}>
                            {made.cells[at]}
                          </td>
                        ))
                      : []),
                  ];
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div aria-live="polite" className="mt-8 grid gap-x-12 gap-y-5 md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,1.5fr)]">
        <p className="font-display text-[26px] leading-8 font-semibold text-balance">{column.decision}</p>
        <div>
          <h3 className="text-body font-semibold">Measured</h3>
          <p className="mt-1 text-[16px] leading-6 text-muted">{column.measured}</p>
        </div>
        <div>
          <h3 className="text-body font-semibold">Reason</h3>
          <p className="mt-1 text-[16px] leading-6 text-muted">{column.reason}</p>
        </div>
      </div>
    </div>
  );
}
