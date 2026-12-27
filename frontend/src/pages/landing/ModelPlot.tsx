/** Every model of the recorded run on one scale: five folds, their mean, and the held-out score. */

import { score } from "../../lib/format";
import { RECORDED_RUN } from "../recordedRun";

const LOW = 0.45;
const HIGH = 0.9;
const at = (value: number) => `${((value - LOW) / (HIGH - LOW)) * 100}%`;
const TICKS = [0.5, 0.6, 0.7, 0.8, 0.9];

const row = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-2.5 sm:grid-cols-[11rem_minmax(0,1fr)_7.5rem]";

export function ModelPlot() {
  const { models, baseline } = RECORDED_RUN;
  return (
    <figure>
      <ul className="flex flex-wrap gap-x-6 gap-y-2 text-body text-muted">
        <li className="flex items-center gap-2"><span className="h-4 w-[3px] rounded-full bg-field/45" /> One fold</li>
        <li className="flex items-center gap-2"><span className="h-3.5 w-3.5 rounded-full bg-field" /> Mean of five folds</li>
        <li className="flex items-center gap-2"><span className="h-3 w-3 rotate-45 border-2 border-text bg-gold" /> Held-out rows</li>
        <li className="flex items-center gap-2"><span className="h-4 border-l-2 border-dashed border-text" /> Baseline {score(baseline, 3)}</li>
      </ul>

      <ol className="mt-6">
        {models.map((model) => (
          <li key={model.family} className={`${row} border-t border-field/15 py-3.5`}>
            <span className="text-[16px] font-medium">{model.label}</span>
            <span className="tnum text-right text-body max-sm:order-2 sm:order-3">
              <span className="sr-only">Cross-validated mean </span>
              <strong className="text-[17px] font-semibold">{score(model.cv, 3)}</strong> ± {score(model.sd, 3)}
              <span className="sr-only">. Folds {model.folds.map((one) => score(one, 3)).join(", ")}. Held-out {score(model.heldOut, 3)}.</span>
            </span>
            <span aria-hidden className="relative h-9 max-sm:order-3 max-sm:col-span-2 sm:order-2">
              <span className="absolute inset-y-0 border-l-2 sm:inset-y-[-14px] border-dashed border-text/60" style={{ left: at(baseline) }} />
              <span className="absolute top-1/2 h-[3px] -translate-y-1/2 bg-field/25" style={{ left: at(Math.min(...model.folds)), right: `calc(100% - ${at(Math.max(...model.folds))})` }} />
              {model.folds.map((value) => (
                <span key={value} className="absolute top-1/2 h-5 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-field/45" style={{ left: at(value) }} />
              ))}
              <span className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-field" style={{ left: at(model.cv) }} />
              <span className="absolute top-0 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/4 rotate-45 border-2 border-text bg-gold" style={{ left: at(model.heldOut) }} />
            </span>
          </li>
        ))}
      </ol>
      <div aria-hidden className={`${row} border-t border-field/15 pt-2`}>
        <span className="max-sm:hidden" />
        <span className="tnum relative block h-10 text-table text-muted max-sm:col-span-2">
          {TICKS.map((tick) => (
            <span key={tick} className="absolute -translate-x-1/2 last:-translate-x-full" style={{ left: at(tick) }}>{tick.toFixed(1)}</span>
          ))}
          <span className="absolute top-5 left-0">Macro F1. The scale starts at 0.45.</span>
        </span>
      </div>
    </figure>
  );
}
