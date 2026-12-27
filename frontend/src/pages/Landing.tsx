/** The front page: one recorded run, followed row by row, then the parts worth a closer look. */

import type { ReactNode } from "react";
import { AccountNav } from "../account/AccountMenu";
import { useSession } from "../account/session";
import { bytes } from "../lib/format";
import { Brand } from "../shell/Brand";
import { ColumnDemo } from "./landing/ColumnDemo";
import { DotStory } from "./landing/DotStory";
import { ModelPlot } from "./landing/ModelPlot";
import { RECORDED_RUN } from "./recordedRun";

const UPLOAD = "#/datasets";
const heading = "font-display text-[clamp(34px,4.6vw,64px)] leading-[1.02] font-semibold tracking-[-0.025em] text-balance";
const wrap = "mx-auto max-w-[1280px] px-5 md:px-12";

const LIMITS = [
  ["One table, one target", "Classification or regression. It does not join files or model time series."],
  ["Six model families", "All are compared with one fixed set of settings each. Afterwards you can tune the one you choose."],
  ["Scores can be slightly high", "Column steps are fitted once on all training rows, not again inside each fold."],
  ["Importance is not cause", "It shows what the model used, not why something happened."],
];

function UploadLink({ className = "" }: { className?: string }) {
  const { status } = useSession();
  return (
    <a href={status === "out" ? "#/sign-up" : UPLOAD} className={`inline-flex h-13 items-center rounded-[8px] px-6 text-[17px] font-semibold transition-colors ${className}`}>
      Upload a dataset
    </a>
  );
}

function Step({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="font-display text-[clamp(28px,4.1vw,60px)] leading-[1.02] font-semibold tracking-[-0.025em] text-balance">{title}</h2>
      <div className="mt-3 max-w-[44ch] space-y-3 text-[clamp(15px,1.3vw,19px)] leading-[1.5] text-pretty text-field-soft md:mt-5">{children}</div>
    </section>
  );
}

const PANELS = [
  <div key="hero" className="px-5 pt-[max(68px,9svh)] md:px-12">
    <h1 className="font-display text-[clamp(48px,min(11.6vw,20svh),190px)] leading-[0.93] [@media(max-height:480px)]:text-[48px] font-semibold tracking-[-0.04em]">
      Train a model <br className="max-sm:hidden" />
      you can explain.
    </h1>
    <div className="mt-[max(20px,4.4svh)] flex flex-wrap items-center gap-x-10 gap-y-5">
      <p className="max-w-[52ch] text-[clamp(16px,1.35vw,20px)] leading-[1.45] text-pretty text-field-soft">
        Upload a table. ML-BenchX prepares each column, compares six models and keeps the evidence for every choice.
      </p>
      <UploadLink className="bg-gold text-text hover:bg-white" />
    </div>
    <p className="mt-[max(12px,2.4svh)] flex flex-wrap items-center gap-x-5 gap-y-1 text-body text-field-soft">
      <span>A recorded run: 891 Titanic passengers, one dot each.</span>
      <span className="inline-flex items-center gap-2"><span aria-hidden className="h-2.5 w-2.5 rounded-full bg-gold" /> Survived</span>
      <span className="inline-flex items-center gap-2"><span aria-hidden className="h-2.5 w-2.5 rounded-full bg-periwinkle" /> Died</span>
    </p>
  </div>,
  <Step key="split" title="First, set 179 rows aside.">
    <p>They stay hidden until the end. Every average, fill value and score up to then comes from the other 712.</p>
    <p>Both groups keep nearly the same share of survivors.</p>
  </Step>,
  <Step key="gaps" title="Then look for gaps.">
    <p>Line the training rows up by age and 137 of them have nowhere to stand. Their age was never written down.</p>
  </Step>,
  <Step key="fill" title="Fill them, and show the cost.">
    <p>The 137 take the training median, 28.5. That leaves a spike no real crowd would have.</p>
    <p>ML-BenchX shows you the spike and adds a column marking which ages were filled.</p>
  </Step>,
  <Step key="train" title="Train six models, five times over.">
    <p>The training rows form five folds. Each round, one fold becomes the exam and the other four teach.</p>
    <p>All six models sit the same five exams, so no model gets easier rows.</p>
  </Step>,
  <Step key="validate" title="Mark every answer.">
    <p>After five rounds, each row has been predicted by a model that never saw it. These are the SVM's answers. Coral rings are mistakes.</p>
    <p>The number above each fold is its score, macro F1.</p>
  </Step>,
  <Step key="compare" title="Compare all six.">
    <p>The rows gather into scores. Each dot is now one fold's score, five for each model, and the line marks the average.</p>
    <p>The SVM averages highest, at 0.806, and is selected.</p>
  </Step>,
  <Step key="test" title="Open the hidden rows once.">
    <p>The selected model gets 147 of 179 right, for a macro F1 of 0.804. The best trivial guess scores 0.488.</p>
    <p>It still misses 22 of the 69 who survived. You see that too.</p>
  </Step>,
];

export function Landing() {
  return (
    <main className="bg-surface text-text">
      <DotStory
        header={
          <header className="flex h-16 items-center justify-between px-5 md:px-12">
            <Brand inverse />
            <AccountNav />
          </header>
        }
        panels={PANELS}
      />

        <section aria-labelledby="columns" className={`${wrap} py-20 md:py-28`}>
          <h2 id="columns" className={`${heading} max-w-[18ch]`}>Every column gets a decision and a reason</h2>
          <p className="mt-5 mb-10 max-w-[58ch] text-[18px] leading-7 text-muted">
            Five rows from the same file. Choose a column to see what happens to it. In the app you can overrule any of these. Numeric columns are then put on one scale.
          </p>
          <ColumnDemo />
        </section>

        <section aria-labelledby="models" className="bg-field-wash">
          <div className={`${wrap} grid gap-x-16 gap-y-10 py-20 md:py-28 lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)]`}>
            <div>
              <h2 id="models" className={heading}>A winner, and by how much</h2>
              <p className="mt-5 max-w-[46ch] text-[18px] leading-7 text-muted">
                The SVM leads by 0.012. Its own score moves by 0.024 from fold to fold, so the lead is thin. You get the spread with the ranking and can judge for yourself.
              </p>
            </div>
            <ModelPlot />
          </div>
        </section>

        <section aria-labelledby="files" className={`${wrap} py-20 md:py-28`}>
          <h2 id="files" className={`${heading} max-w-[20ch]`}>Leave with everything needed to repeat it</h2>
          <p className="mt-5 max-w-[58ch] text-[18px] leading-7 text-muted">
            The winning model is yours too. Give it new rows here, or download it with its preprocessing and run it on your own computer.
          </p>
          <ul className="mt-12 md:columns-2 md:gap-16">
            {RECORDED_RUN.files.map((file) => (
              <li key={file.name} className="flex break-inside-avoid items-baseline justify-between gap-6 border-t border-line py-3.5">
                <span>
                  <span className="block font-mono text-[16px] font-medium">{file.name}</span>
                  <span className="text-[15px] text-muted">{file.about}</span>
                </span>
                <span className="tnum shrink-0 text-[15px] text-muted">{bytes(file.bytes)}</span>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="limits" className={`${wrap} border-t border-line py-20 md:py-24`}>
          <div className="grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)]">
            <h2 id="limits" className={heading}>What it does not do</h2>
            <dl className="grid gap-x-12 gap-y-8 sm:grid-cols-2">
              {LIMITS.map(([title, detail]) => (
                <div key={title}>
                  <dt className="text-[18px] leading-6 font-semibold">{title}</dt>
                  <dd className="mt-1.5 text-[16px] leading-6 text-muted">{detail}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section aria-labelledby="start" className="bg-gold">
          <div className={`${wrap} flex flex-wrap items-end justify-between gap-x-12 gap-y-8 py-16 md:py-24`}>
            <div>
              <h2 id="start" className="font-display text-[clamp(48px,9vw,132px)] leading-[0.93] font-semibold tracking-[-0.04em]">Bring a table.</h2>
              <p className="mt-5 text-[18px] leading-7">CSV, TSV, Excel, JSON or Parquet, up to 50{"\u00a0"}MB.</p>
            </div>
            <UploadLink className="bg-field text-white hover:bg-text" />
          </div>
        </section>
    </main>
  );
}
